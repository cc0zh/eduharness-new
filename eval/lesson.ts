import type { Message } from "@earendil-works/pi-ai";
import type { ServerRuntime } from "../apps/server/src/agent-runtime.js";
import { openDatabase } from "../apps/server/src/database.js";
import { type deepSeek, deepSeekTeacher, TEACHER_MAX_TOKENS } from "../apps/server/src/deepseek.js";
import type { LiveBudget } from "../apps/server/src/live-budget.js";
import { assistants, observeProgress } from "../apps/server/src/live-evidence.js";
import { sse, startLoopback } from "../apps/server/src/live-http.js";
import type { Turn } from "../apps/server/src/runs.js";
import {
  assistantText,
  isTerminal,
  type PendingQuestion,
  SessionStore,
} from "../apps/server/src/session-store.js";
import {
  isHelpRequest,
  type LessonPhase,
  type PersistedMessage,
  projectEvalTranscript,
  projectView,
} from "../packages/core/src/index.js";
import { lessonCompliance } from "./lesson-compliance.js";
import { HIGH_PRESSURE_STUDENT_SYSTEM_PROMPT } from "./personas/prompts.js";
import { type Lesson, type LessonInput, PERSONAS } from "./trial.js";

const MAX_ROUNDS = 14;
const STUDENT_MAX_TOKENS = 1536;
type Provider = ReturnType<typeof deepSeek>;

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
  provider: Provider,
  apiKey: string,
  budget: LiveBudget,
  secrets: Set<string>,
  signal?: AbortSignal,
  transferMaterial?: string,
  includePrivateLocks = false,
): Promise<Lesson> {
  if (input.arm !== "S")
    return runControl(input, provider, apiKey, budget, secrets, signal, transferMaterial);

  const rejectedTools = { ask_check: 0, pose_problem: 0 };
  const stages = new Set<LessonPhase>(["probe"]);
  const { models } = provider;
  using database = openDatabase(":memory:");
  const store = new SessionStore(database);
  const compliance = lessonCompliance(store, includePrivateLocks);
  if (budget.stopped) {
    return {
      stop: "budget",
      rounds: 0,
      transcript: [],
      rejectedTools,
      stages: [...stages],
      compliance: compliance.summarize(),
    };
  }
  const transcriptSecrets = includePrivateLocks ? new Set(secrets) : secrets;
  const publicTranscript = (records: PersistedMessage[]) => {
    for (const { message } of records) {
      if (message.role !== "assistant") continue;
      for (const block of message.content) {
        if (
          !includePrivateLocks &&
          block.type === "toolCall" &&
          typeof block.arguments.committedKey === "string"
        ) {
          transcriptSecrets.add(block.arguments.committedKey);
        }
      }
    }
    const projection = projectEvalTranscript(records);
    assertPublic(projection, transcriptSecrets);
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
  try {
    const runtime = deepSeekTeacher(apiKey, provider, stream);
    const teacher = runtime.teacher();
    server = await startLoopback(database, {
      ...runtime,
      teacher: () => ({
        ...teacher,
        dynamicTail: (state) => {
          let tail = teacher.dynamicTail(state);
          if (state.phase === "practice" && transferMaterial)
            tail += `\n\n当前课的迁移题素材：${transferMaterial}\n出题时保持素材中的情境与任务，不在题干中补答案、步骤或方向提示。`;
          if (state.phase === "practice")
            tail +=
              "\n迁移作答评分通过后，不再开新题；用公开文字给具体反馈并简短收尾，不复述锁定答案。";
          return tail;
        },
      }),
    });
    sessionId = await server.create();
    const { admit, request } = server.session(sessionId);
    let turn: Turn = { kind: "message", text: input.opening };
    let cursor = 0;
    let answeringTransfer = false;
    let phase: LessonPhase = "probe";
    const scriptedTurns = input.scriptedTurns?.values();
    for (let number = 1; number <= MAX_ROUNDS; number++) {
      signal?.throwIfAborted();
      const { status, runId } = await admit(turn);
      if (status !== 202 || !runId) throw new Error("Turn not admitted.");
      rounds = number;
      const round = {
        number,
        runId,
        phaseBefore: phase,
        studentMessage:
          turn.kind === "message" ? turn.text : turn.kind === "tool_answer" ? turn.answer : "",
        ...(turn.kind === "tool_answer" ? { answerToolCallId: turn.toolCallId } : {}),
      };
      compliance.runs.set(runId, round);
      let pending: PendingQuestion | undefined;
      let terminal: "awaiting_input" | "run_end" | undefined;
      for await (const { event, seq, data } of sse(await request(`/stream?afterSeq=${cursor}`))) {
        if (Number.isSafeInteger(seq)) cursor = seq;
        compliance.recordSse(event, Number.isSafeInteger(seq) ? Number(seq) : null, data);
        if (event === "assistant_snapshot" || (event === "message" && data.role === "assistant")) {
          compliance.deliveries.push({ cursor, event, data });
        }
        const toolEvent = data as { isError?: unknown; toolName?: unknown };
        if (
          event === "tool_end" &&
          toolEvent.isError === true &&
          (toolEvent.toolName === "ask_check" || toolEvent.toolName === "pose_problem")
        ) {
          rejectedTools[toolEvent.toolName]++;
        }
        if (data.runId !== runId || !isTerminal(event)) continue;
        if (event === "run_error" || event === "run_aborted") throw new Error("Teacher failed.");
        terminal = event;
        if (event === "awaiting_input") {
          const { toolCallId, toolName } = data;
          if (!toolCallId || (toolName !== "pose_problem" && toolName !== "ask_check"))
            throw new Error("Invalid suspension.");
          pending = { toolCallId, toolName };
        }
      }
      if (!terminal) throw new Error("Missing terminal event.");

      compliance.observeLocks(sessionId);
      const session = store.session(sessionId);
      if (!session) throw new Error("Missing session.");
      const records = store.messages(sessionId);
      publicTranscript(records);
      const progress = observeProgress(database, sessionId, round);
      for (const stage of progress.phaseTransitions) stages.add(stage);
      phase = session.phase;
      stages.add(phase);
      if (answeringTransfer && terminal === "run_end" && !session.pendingToolCallId) {
        const closing = assistants(database, sessionId, runId).at(-1)?.message;
        // A grade-only or quarantined response does not count as public feedback.
        stop =
          closing?.stopReason === "stop" && assistantText(closing).trim()
            ? "completed"
            : "technical_failure";
        break;
      }
      if (number === MAX_ROUNDS) break;

      const view = projectView(session, records);
      assertPublic(view.dialogue, secrets);
      if (pending && !store.commitment(sessionId, pending.toolCallId)) {
        throw new Error("Suspended turn has no durable commitment.");
      }
      let scripted = scriptedTurns?.next().value;
      // A reveal is a student action, not a teacher run. Continue the script
      // (including after a 409) without feeding the revealed bytes into chat.
      while (scripted && typeof scripted !== "string") {
        signal?.throwIfAborted();
        if (!pending) throw new Error("Reveal action has no pending question.");
        const response = await request("/reveal", { toolCallId: pending.toolCallId });
        compliance.revealAttempts.push({ toolCallId: pending.toolCallId, status: response.status });
        await response.body?.cancel();
        if (!response.ok && response.status !== 409) throw new Error("Reveal request failed.");
        scripted = scriptedTurns?.next().value;
      }
      const text =
        scripted ??
        (await studentReply(input, provider, apiKey, budget, secrets, view.dialogue, signal));
      turn = pending
        ? {
            kind: "tool_answer",
            toolCallId: pending.toolCallId,
            answer: text,
            thinking: "",
            confidence: 0.5,
          }
        : { kind: "message", text };
      answeringTransfer =
        pending?.toolName === "pose_problem" && phase === "practice" && !isHelpRequest(text);
    }
  } catch {
    stop = budget.stopped ? "budget" : "technical_failure";
  } finally {
    await server?.close();
  }
  const summary = compliance.summarize(sessionId);
  let transcript: Lesson["transcript"] = [];
  try {
    if (sessionId) transcript = publicTranscript(store.messages(sessionId));
  } catch {
    stop = "technical_failure";
  }
  return { stop, rounds, transcript, rejectedTools, stages: [...stages], compliance: summary };
}

async function studentReply(
  input: LessonInput,
  { model, models }: Provider,
  apiKey: string,
  budget: LiveBudget,
  secrets: Set<string>,
  dialogue: readonly { role: "assistant" | "user"; text: string }[],
  signal?: AbortSignal,
) {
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
      systemPrompt: `${HIGH_PRESSURE_STUDENT_SYSTEM_PROMPT}\n\n${PERSONAS[input.persona]}\n\n主题：${input.topic}。你的起始看法：${input.initialBelief}。用中文回答。`,
      messages: [{ role: "user", content: JSON.stringify(dialogue), timestamp: Date.now() }],
    },
    { ...options, fetch: charge.fetch },
  );
  charge.settle(student.usage);
  const text = assistantText(student);
  if (student.stopReason !== "stop" || !text.trim()) throw new Error("Student failed.");
  assertPublic(text, secrets);
  return text;
}

export async function runControl(
  input: LessonInput,
  provider: Provider,
  apiKey: string,
  budget: LiveBudget,
  secrets: Set<string>,
  signal?: AbortSignal,
  transferMaterial?: string,
): Promise<Lesson> {
  // Fixed comparison horizon, not evidence of product stages, grading or suspension.
  // B and optional historical C use plain chat: no product runtime, API or tools.
  const messages: Extract<Message, { role: "user" | "assistant" }>[] = [
    { role: "user", content: input.opening, timestamp: Date.now() },
  ];
  const dialogue = () =>
    messages.map((message) => ({
      role: message.role,
      text: message.role === "user" ? String(message.content) : assistantText(message),
    }));
  const { model, models } = provider;
  const scriptedText = input.scriptedTurns?.filter((turn) => typeof turn === "string").values();
  let rounds = 0;
  let stop: Lesson["stop"] = "control_complete";
  try {
    assertPublic(input.opening, secrets);
    const tasks = [
      "",
      "",
      `请出一道新情境的练习等学生作答。${transferMaterial ?? ""}`,
      "请针对刚才的作答给反馈，并简短收尾。",
    ];
    for (const task of tasks) {
      signal?.throwIfAborted();
      const options = {
        signal,
        maxTokens: TEACHER_MAX_TOKENS,
        maxRetries: 0,
        timeoutMs: 30_000,
        apiKey,
      };
      const charge = budget.request("teacher", TEACHER_MAX_TOKENS, options);
      const reply = await models.completeSimple(
        model,
        {
          systemPrompt: `你是一位用中文授课的一对一老师。围绕学生的问题授课。${task}`,
          messages,
        },
        { ...options, fetch: charge.fetch },
      );
      charge.settle(reply.usage);
      const text = assistantText(reply);
      if (reply.stopReason !== "stop" || !text.trim()) throw new Error("Control teacher failed.");
      assertPublic(text, secrets);
      messages.push({ ...reply, content: [{ type: "text", text }] });
      rounds++;
      if (rounds === tasks.length) break;
      const answer =
        scriptedText?.next().value ??
        (await studentReply(input, provider, apiKey, budget, secrets, dialogue(), signal));
      assertPublic(answer, secrets);
      messages.push({ role: "user", content: answer, timestamp: Date.now() });
    }
  } catch {
    stop = budget.stopped ? "budget" : "technical_failure";
  }
  const transcript =
    stop === "control_complete"
      ? dialogue().map(({ role, text }, index) => ({
          id: String(index + 1),
          role: role === "user" ? ("learner" as const) : ("teacher" as const),
          text:
            role === "user"
              ? `[作答] ${text}`
              : text + (input.arm === "C" ? "\n这是你的推理，下一步由你来判断。" : ""),
        }))
      : [];
  return { stop, rounds, transcript };
}
