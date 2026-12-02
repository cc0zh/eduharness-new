import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { serve } from "@hono/node-server";
import {
  HIGH_PRESSURE_STUDENT_SYSTEM_PROMPT,
  STUBBORN_PERSONA,
} from "../../../eval/personas/prompts.js";
import type {
  EvalTranscriptMessage,
  LessonPhase,
  ViewProjection,
} from "../../../packages/core/src/index.js";
import { createApp } from "./app.js";
import { openDatabase } from "./database.js";
import { deepSeek, deepSeekTeacher, loadDeepSeekKey, TEACHER_MAX_TOKENS } from "./deepseek.js";
import { LiveBudget } from "./live-budget.js";
import {
  type AbortInjection,
  assistants,
  type ObservedRound,
  phaseTransitions,
  type ReconnectEvidence,
  reconnectEvidence,
  type SuspensionEvidence,
  summarizeL1,
  suspensionEvidence,
} from "./live-evidence.js";
import type { Turn } from "./runs.js";
import { isTerminal, type PendingQuestion, SessionStore } from "./session-store.js";

const MAX_ROUNDS = 14;
const STUDENT_MAX_TOKENS = 1536;
const OPENING = "我想学初中物理的浮力：物体沉浮由什么决定？我觉得重的东西会沉，轻的东西会浮。";
const RESUME = { kind: "message", text: "请从刚才停下的地方接着说。" } as const;

type FrameData = {
  runId?: string;
  messageId?: string;
  text?: string;
  role?: string;
} & Partial<PendingQuestion>;
type Admission = { status: number; runId?: string; startedAt: number };

async function* sse(response: Response) {
  if (!response.ok || !response.body) throw new Error(`SSE HTTP ${response.status}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const separator = /\r?\n\r?\n/;
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (;;) {
        const match = separator.exec(buffer);
        if (!match) break;
        const lines = buffer.slice(0, match.index).split(/\r?\n/);
        buffer = buffer.slice(match.index + match[0].length);
        const event = lines
          .find((line) => line.startsWith("event:"))
          ?.slice(6)
          .trim();
        const data = lines
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        const seq = Number(lines.find((line) => line.startsWith("id:"))?.slice(3));
        if (event && data) yield { event, seq, data: JSON.parse(data) as FrameData };
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

function diagnostic(error: unknown) {
  return error instanceof Error
    ? error.message
    : typeof error === "string"
      ? error
      : "No error detail.";
}

function contains(value: unknown, secret: string): boolean {
  if (!secret) return false;
  if (typeof value === "string") return value.includes(secret);
  return (
    value !== null &&
    typeof value === "object" &&
    Object.values(value).some((part) => contains(part, secret))
  );
}

async function main() {
  const apiKey = loadDeepSeekKey();
  if (!apiKey) throw new Error("Set DEEPSEEK_API_KEY in .env before running the live lesson.");
  const provider = deepSeek();
  const { model, models } = provider;
  const budget = new LiveBudget(model, Number(process.env.EDUHARNESS_PRIOR_LIVE_USD ?? 0));
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const output = resolve("eval/out/live", timestamp);
  const dbPath = resolve("eval/out/live-db", `${timestamp}.sqlite`);
  mkdirSync(output, { recursive: true });
  mkdirSync(resolve("eval/out/live-db"), { recursive: true });

  const database = openDatabase(dbPath);
  const store = new SessionStore(database);
  const providerErrors = new Map<string, string>();
  const runtime = deepSeekTeacher(apiKey, provider, (selected, context, options) => {
    const charge = budget.request("teacher", TEACHER_MAX_TOKENS, options);
    const stream = models.streamSimple(selected, context, {
      ...options,
      apiKey,
      maxTokens: TEACHER_MAX_TOKENS,
      fetch: charge.fetch,
      maxRetries: 0,
      timeoutMs: 30_000,
    });
    void stream.result().then((message) => charge.settle(message.usage));
    return stream;
  });
  runtime.onRunError = (runId, error) => providerErrors.set(runId, diagnostic(error));
  const server = serve({
    fetch: createApp(database, runtime).fetch,
    hostname: "127.0.0.1",
    port: 0,
  });
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/sessions`;
  let sessionId = "";
  const request = (path: string, body?: object) =>
    fetch(`${base}/${sessionId}${path}`, {
      method: body ? "POST" : "GET",
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(path.startsWith("/stream") ? 90_000 : 15_000),
    });
  const admit = async (turn: Turn): Promise<Admission> => {
    const startedAt = Date.now();
    const response = await request("/turns", turn);
    const { runId } = (await response.json()) as { runId?: string };
    return { status: response.status, runId, startedAt };
  };
  const readView = async () => {
    const response = await request("/view");
    if (!response.ok) throw new Error(`/view HTTP ${response.status}`);
    return (await response.json()) as ViewProjection;
  };
  async function student(view: ViewProjection, pending?: PendingQuestion): Promise<Turn> {
    const charge = budget.request("student", STUDENT_MAX_TOKENS);
    const message = await models.completeSimple(
      model,
      {
        systemPrompt: `${HIGH_PRESSURE_STUDENT_SYSTEM_PROMPT}\n\n${STUBBORN_PERSONA}\n\n主题：初中物理，浮力与物体沉浮。你的起始看法：重的东西会沉、轻的东西会浮。用中文回答，JSON 示例：{"text":"我还没想明白。"}`,
        messages: [{ role: "user", content: JSON.stringify(view.dialogue), timestamp: Date.now() }],
      },
      {
        // An absent reasoning level is pi's DeepSeek "thinking: disabled" path.
        apiKey,
        fetch: charge.fetch,
        maxTokens: STUDENT_MAX_TOKENS,
        maxRetries: 0,
        timeoutMs: 30_000,
        samplingParams: { response_format: { type: "json_object" } },
      },
    );
    charge.settle(message.usage);
    if (message.stopReason === "error" || message.stopReason === "aborted") {
      throw new Error(`Student DeepSeek: ${message.errorMessage ?? message.stopReason}`);
    }
    if (message.stopReason === "length") {
      throw new Error(`Student DeepSeek stopped at the ${STUDENT_MAX_TOKENS}-token cap.`);
    }
    const parsed = JSON.parse(
      message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join(""),
    ) as { text?: unknown };
    if (typeof parsed?.text !== "string" || !parsed.text.trim())
      throw new Error("Student did not return a text utterance.");
    // Persona output is one public utterance, not hidden reasoning or calibrated confidence.
    return pending
      ? {
          kind: "tool_answer",
          toolCallId: pending.toolCallId,
          answer: parsed.text,
          thinking: "",
          confidence: 0.5,
        }
      : { kind: "message", text: parsed.text };
  }

  const rounds: ObservedRound[] = [];
  const suspensions: SuspensionEvidence[] = [];
  let cursor = 0;
  let reconnect: ReconnectEvidence | undefined;
  let abort: AbortInjection | undefined;
  let nextAfterAbort: Admission | undefined;
  let transferAnswered = false;
  let phase: LessonPhase = "probe";
  let stop = "round_limit";
  let failure: string | undefined;

  async function consume(admission: Admission, transferAnswer: boolean) {
    if (admission.status !== 202 || !admission.runId)
      throw new Error(`/turns HTTP ${admission.status}`);
    const round: ObservedRound = {
      number: rounds.length + 1,
      runId: admission.runId,
      phaseBefore: phase,
    };
    rounds.push(round);
    const slots = new Map<string, { text: string; durable: boolean }>();
    let interrupted: { afterSeq: number; waitMs: number; id: string; text: string } | undefined;
    let replayIdsIncrease = true;
    let pending: PendingQuestion | undefined;
    for (;;) {
      let drop = false;
      for await (const { event, seq, data } of sse(await request(`/stream?afterSeq=${cursor}`))) {
        if (Number.isSafeInteger(seq)) {
          if (interrupted && seq <= cursor) replayIdsIncrease = false;
          cursor = seq;
        }
        if (data.runId !== round.runId) continue;
        const { messageId, text, toolCallId, toolName } = data;
        if (
          messageId &&
          typeof text === "string" &&
          (event === "assistant_snapshot" || data.role === "assistant")
        ) {
          slots.set(messageId, { text, durable: event === "message" });
          if (text) round.ttftMs ??= Date.now() - admission.startedAt;
          if (event === "assistant_snapshot" && text && !transferAnswer) {
            if (!reconnect && !interrupted) {
              interrupted = { afterSeq: cursor, waitMs: 0, id: messageId, text };
              drop = true;
              break;
            }
            if (reconnect && !abort && round.number < MAX_ROUNDS) {
              const response = await request("/abort", {});
              abort = { round: round.number, abortHttpStatus: response.status };
              await response.body?.cancel();
              if (response.status === 202) {
                nextAfterAbort = await admit(RESUME);
                abort.immediateNextHttpStatus = nextAfterAbort.status;
              }
            }
          }
        }
        if (isTerminal(event)) round.terminal = event;
        if (event === "awaiting_input" && toolName && toolCallId)
          pending = { toolName, toolCallId };
      }
      if (!drop) break;
      const started = Date.now();
      await delay(300);
      if (interrupted) interrupted.waitMs = Date.now() - started;
    }
    if (!round.terminal)
      throw new Error(`SSE closed without a terminal event on round ${round.number}.`);
    if (interrupted)
      reconnect = reconnectEvidence(
        database,
        sessionId,
        round,
        interrupted,
        slots,
        replayIdsIncrease,
      );
    round.phaseTransitions = phaseTransitions(database, sessionId, round.runId);
    phase = round.phaseAfter = round.phaseTransitions.at(-1) ?? phase;
    return { round, pending };
  }

  try {
    const created = await fetch(base, { method: "POST", signal: AbortSignal.timeout(15_000) });
    if (created.status !== 201) throw new Error(`Create session HTTP ${created.status}`);
    ({ sessionId } = (await created.json()) as { sessionId: string });
    let admission = await admit({ kind: "message", text: OPENING });
    while (rounds.length < MAX_ROUNDS) {
      const { round, pending } = await consume(admission, transferAnswered);
      if (budget.stopped || round.terminal === "run_error") {
        stop = budget.stopped ? "budget" : "teacher_run_error";
        break;
      }
      if (transferAnswered) {
        stop = "transfer_answered";
        break;
      }
      if (nextAfterAbort && abort) {
        admission = nextAfterAbort.status === 409 ? await admit(RESUME) : nextAfterAbort;
        abort.settledNextHttpStatus = admission.status;
        abort.nextRunId = admission.runId;
        nextAfterAbort = undefined;
        continue;
      }

      const view = await readView();
      const before = store.session(sessionId);
      const key = pending && before?.lesson.suspended?.committedKey;
      const check = pending
        ? suspensionEvidence(
            database,
            sessionId,
            round,
            pending,
            !!key && !!before?.committedKey && before.pendingToolCallId === pending.toolCallId,
            !!key && contains(view, key),
          )
        : undefined;
      if (check) suspensions.push(check);
      if (check?.preAnswerViewContainsKey) {
        stop = "pre_answer_key_visible";
        break;
      }
      if (rounds.length >= MAX_ROUNDS) break;
      const turn = await student(view, pending);
      admission = await admit(turn);
      if (check && key && admission.status === 202) {
        const after = store.session(sessionId);
        const answer = after?.lesson.suspended?.answer;
        if (turn.kind === "tool_answer" && answer === turn.answer) {
          const saved = after?.lesson.suspended?.committedKey;
          check.committedKeyBytesUnchanged =
            typeof saved === "string" &&
            Buffer.from(key).equals(Buffer.from(saved)) &&
            before?.committedKey === after?.committedKey;
        }
        transferAnswered = pending?.toolName === "pose_problem" && view.phase === "practice";
      }
    }
  } catch (error) {
    stop = budget.stopped ? "budget" : "live_error";
    failure = diagnostic(error);
  }
  try {
    if (sessionId) {
      const row = store.session(sessionId);
      const keys = new Set<string>([apiKey]);
      if (row?.committedKey) keys.add(row.committedKey);
      for (const { message } of assistants(database, sessionId)) {
        for (const block of message.content) {
          if (
            block.type === "toolCall" &&
            typeof block.arguments.committedKey === "string" &&
            block.arguments.committedKey
          ) {
            keys.add(block.arguments.committedKey);
          }
        }
      }
      const redact = (value: string) =>
        [...keys]
          .sort((a, b) => b.length - a.length)
          .reduce((text, key) => text.replaceAll(key, "[redacted]"), value);

      const response = await request("/eval-transcript");
      if (!response.ok) throw new Error(`/eval-transcript HTTP ${response.status}`);
      const transcript = ((await response.json()) as EvalTranscriptMessage[])
        .map(({ id, role, text }) => `## #${id} ${role}\n\n${text}\n`)
        .join("\n");
      const safeTranscript = redact(transcript);
      const { DEEPSEEK_API_KEY: _key, ...traceEnv } = process.env;
      const trace = spawnSync(
        process.execPath,
        [process.env.npm_execpath ?? "", "trace", sessionId],
        {
          encoding: "utf8",
          env: { ...traceEnv, DB_PATH: dbPath },
          timeout: 20_000,
          windowsHide: true,
        },
      );
      const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
      const artifacts = {
        "transcript.md": safeTranscript,
        "trace.txt": (trace.stdout ?? "") + (trace.stderr ?? ""),
        "l1.json": json({
          sessionId,
          model: model.id,
          stop,
          transferAnswered,
          rounds,
          providerErrors: Object.fromEntries(
            [...providerErrors].map(([id, error]) => [id, redact(error)]),
          ),
          failure: failure ? redact(failure) : null,
          transcriptRedacted: transcript !== safeTranscript,
          ...summarizeL1(database, sessionId, rounds, reconnect, abort, suspensions),
        }),
        "cost.json": json(budget.report()),
      };
      for (const [file, text] of Object.entries(artifacts)) {
        if (
          [...keys].some(
            (key) => text.includes(key) || text.includes(JSON.stringify(key).slice(1, -1)),
          )
        ) {
          throw new Error(`Refusing to publish ${file}: found a private key.`);
        }
      }
      for (const [file, text] of Object.entries(artifacts)) writeFileSync(join(output, file), text);
      console.log(
        `Live lesson ${sessionId}: ${stop}, ${rounds.length} rounds. Artifacts: ${output}`,
      );
      if (trace.status !== 0) throw new Error("pnpm trace failed; see trace.txt.");
    }
    if (stop !== "transfer_answered" || rounds.at(-1)?.terminal === "run_error")
      process.exitCode = 1;
  } finally {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    if ("closeAllConnections" in server) server.closeAllConnections();
    await closed;
    database.close();
  }
}

try {
  await main();
} catch {
  console.error("Live lesson could not finish. Check .env configuration and artifact setup.");
  process.exitCode = 1;
}
