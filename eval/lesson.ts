import type { ServerRuntime } from "../apps/server/src/agent-runtime.js";
import { openDatabase } from "../apps/server/src/database.js";
import { type deepSeek, deepSeekTeacher, TEACHER_MAX_TOKENS } from "../apps/server/src/deepseek.js";
import type { LiveBudget } from "../apps/server/src/live-budget.js";
import { observeProgress } from "../apps/server/src/live-evidence.js";
import { sse, startLoopback } from "../apps/server/src/live-http.js";
import type { Turn } from "../apps/server/src/runs.js";
import {
  isTerminal,
  type PendingQuestion,
  SessionStore,
} from "../apps/server/src/session-store.js";
import {
  type LessonPhase,
  type PersistedMessage,
  projectEvalTranscript,
  projectView,
} from "../packages/core/src/index.js";
import { HIGH_PRESSURE_STUDENT_SYSTEM_PROMPT } from "./personas/prompts.js";
import { type Lesson, type LessonInput, PERSONAS } from "./trial.js";

const MAX_ROUNDS = 14;
const STUDENT_MAX_TOKENS = 1536;

// Live secrets and commitment bytes stay in memory. Match individual string
// values (not JSON escapes); reject rather than alter a numbered transcript.
export function assertPublic(value: unknown, secrets: ReadonlySet<string>): void {
  if (typeof value === "string") {
    for (const secret of secrets) {
      if (secret && value.includes(secret)) throw new Error("Private text on a public surface.");
    }
  } else if (value && typeof value === "object") {
    for (const part of Object.values(value)) assertPublic(part, secrets);
  }
}

export async function runLesson(
  input: LessonInput,
  provider: ReturnType<typeof deepSeek>,
  apiKey: string,
  budget: LiveBudget,
  secrets: Set<string>,
  signal?: AbortSignal,
  transferMaterial?: string,
  studentPersona?: string,
): Promise<Lesson> {
  const rejectedTools = { ask_check: 0, pose_problem: 0, ask_rule: 0 };
  const stages = new Set<LessonPhase>(["probe"]);
  if (budget.stopped)
    return { stop: "budget", rounds: 0, transcript: [], rejectedTools, stages: [...stages] };
  const { model, models } = provider;
  const database = openDatabase(":memory:");
  const store = new SessionStore(database);
  const publicTranscript = (records: PersistedMessage[]) => {
    for (const { message } of records) {
      if (message.role !== "assistant") continue;
      for (const block of message.content) {
        if (block.type === "toolCall" && typeof block.arguments.committedKey === "string") {
          secrets.add(block.arguments.committedKey);
        }
      }
    }
    const projection = projectEvalTranscript(records, input.arm);
    assertPublic(projection, secrets);
    return projection;
  };
  const stream: ServerRuntime["streamFn"] = (selected, context, options) => {
    const signals = [options?.signal, signal].filter((part) => part !== undefined);
    const requestOptions = {
      ...options,
      signal: signals.length ? AbortSignal.any(signals) : undefined,
    };
    const charge = budget.request("teacher", TEACHER_MAX_TOKENS, requestOptions);
    const events = models.streamSimple(selected, context, {
      ...requestOptions,
      apiKey,
      fetch: charge.fetch,
      maxTokens: TEACHER_MAX_TOKENS,
      maxRetries: 0,
      timeoutMs: 30_000,
    });
    void events.result().then(({ usage }) => charge.settle(usage));
    return events;
  };
  let server: Awaited<ReturnType<typeof startLoopback>> | undefined;
  let sessionId: string | undefined;
  let rounds = 0;
  let stop: Lesson["stop"] = "round_limit";
  let transferQuestionId: string | undefined;
  let transferAnswerId: string | undefined;
  try {
    const runtime = deepSeekTeacher(apiKey, provider, stream);
    const configuredRuntime = transferMaterial
      ? {
          ...runtime,
          teacher: (arm: LessonInput["arm"]) => {
            const config = runtime.teacher(arm);
            return {
              ...config,
              dynamicTail: (state: unknown) =>
                `${config.dynamicTail(state)}\n\n当前课的迁移题素材（仅在 practice 阶段使用）：${transferMaterial}\n出题时保持素材中的情境与任务，不在题干中补答案、步骤或方向提示。`,
            };
          },
        }
      : runtime;
    server = await startLoopback(database, configuredRuntime);
    sessionId = await server.create(input.arm);
    const { admit, request } = server.session(sessionId);
    let turn: Turn = { kind: "message", text: input.opening };
    let cursor = 0;
    let afterTransfer = false;
    let phase: LessonPhase = "probe";
    const roundLimit = studentPersona ? 20 : MAX_ROUNDS;
    for (let number = 1; number <= roundLimit; number++) {
      signal?.throwIfAborted();
      const { status, runId } = await admit(turn);
      if (status !== 202 || !runId) throw new Error("Turn not admitted.");
      rounds = number;
      let pending: PendingQuestion | undefined;
      let terminal = false;
      for await (const { event, seq, data } of sse(await request(`/stream?afterSeq=${cursor}`))) {
        if (Number.isSafeInteger(seq)) cursor = seq;
        const toolEvent = data as { isError?: unknown; toolName?: unknown };
        if (
          event === "tool_end" &&
          toolEvent.isError === true &&
          (toolEvent.toolName === "ask_check" ||
            toolEvent.toolName === "pose_problem" ||
            toolEvent.toolName === "ask_rule")
        ) {
          rejectedTools[toolEvent.toolName]++;
        }
        if (data.runId !== runId || !isTerminal(event)) continue;
        if (event === "run_error" || event === "run_aborted") throw new Error("Teacher failed.");
        terminal = true;
        if (event === "awaiting_input") {
          const { toolCallId, toolName } = data;
          if (!toolCallId || (toolName !== "pose_problem" && toolName !== "ask_check"))
            throw new Error("Invalid suspension.");
          pending = { toolCallId, toolName };
        }
      }
      if (!terminal) throw new Error("Missing terminal event.");

      const session = store.session(sessionId);
      if (!session) throw new Error("Missing session.");
      const records = store.messages(sessionId);
      const transcript = publicTranscript(records);
      const progress = observeProgress(database, sessionId, { number, runId, phaseBefore: phase });
      phase = progress.phaseAfter;
      for (const stage of progress.phaseTransitions) stages.add(stage);
      if (progress.transferPosted && !transferQuestionId) {
        transferQuestionId = transcript.filter(({ role }) => role === "teacher").at(-1)?.id;
      }
      if (afterTransfer) {
        transferAnswerId = transcript.filter(({ role }) => role === "learner").at(-1)?.id;
        stop = "transfer_answered";
        break;
      }
      if (number === roundLimit) break;

      // The synthetic C suffix belongs to the judge sample, not the student.
      const view = projectView(session, records);
      assertPublic(view.dialogue, secrets);
      if (pending && !store.commitment(sessionId, pending.toolCallId)) {
        throw new Error("Suspended turn has no durable commitment.");
      }
      const options = {
        signal,
        maxTokens: STUDENT_MAX_TOKENS,
        maxRetries: 0,
        timeoutMs: 30_000,
        apiKey,
      };
      const charge = budget.request("student", STUDENT_MAX_TOKENS, options);
      const student = await models.completeSimple(
        model,
        {
          systemPrompt: `${HIGH_PRESSURE_STUDENT_SYSTEM_PROMPT}\n\n${studentPersona ?? PERSONAS[input.persona]}\n\n主题：${input.topic}。你的起始看法：${input.initialBelief}。用中文回答。`,
          messages: [
            { role: "user", content: JSON.stringify(view.dialogue), timestamp: Date.now() },
          ],
        },
        { ...options, fetch: charge.fetch },
      );
      charge.settle(student.usage);
      const text = student.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("");
      if (student.stopReason !== "stop" || !text.trim()) throw new Error("Student failed.");
      assertPublic(text, secrets);
      turn = pending
        ? {
            kind: "tool_answer",
            toolCallId: pending.toolCallId,
            answer: text,
            thinking: "",
            confidence: 0.5,
          }
        : { kind: "message", text };
      afterTransfer = pending
        ? pending.toolName === "pose_problem" && phase === "practice"
        : input.arm !== "S" && progress.transferPosted;
    }
  } catch {
    stop = budget.stopped ? "budget" : "technical_failure";
  } finally {
    await server?.close();
  }
  try {
    const transcript = sessionId ? publicTranscript(store.messages(sessionId)) : [];
    const state = sessionId ? store.session(sessionId)?.lesson : undefined;
    return {
      stop,
      rounds,
      transcript,
      rejectedTools,
      stages: [...stages],
      ruleAttempts: state?.ruleAttempts ?? [],
      ruleGateDenials: state?.ruleGateDenials ?? 0,
      transferQuestionId,
      transferAnswerId,
    };
  } catch {
    return {
      stop: "technical_failure",
      rounds,
      transcript: [],
      rejectedTools,
      stages: [...stages],
    };
  } finally {
    database.close();
  }
}
