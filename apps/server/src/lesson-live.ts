import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  HIGH_PRESSURE_STUDENT_SYSTEM_PROMPT,
  STUBBORN_PERSONA,
} from "../../../eval/personas/prompts.js";
import {
  type EvalTranscriptMessage,
  type LessonPhase,
  projectView,
  type ViewProjection,
} from "../../../packages/core/src/index.js";
import { openDatabase } from "./database.js";
import { deepSeek, deepSeekTeacher, loadDeepSeekKey, TEACHER_MAX_TOKENS } from "./deepseek.js";
import { abortExperiment } from "./live-abort.js";
import { LiveBudget } from "./live-budget.js";
import {
  assistants,
  type Disconnect,
  type DropKind,
  type ObservedRound,
  observeProgress,
  type ReconnectEvidence,
  reconnectEvidence,
  type StreamSlot,
  type SuspensionEvidence,
  summarizeL1,
  suspensionEvidence,
} from "./live-evidence.js";
import { type Admission, diagnostic, sse, startLoopback } from "./live-http.js";
import type { Turn } from "./runs.js";
import { type Arm, isTerminal, type PendingQuestion, SessionStore } from "./session-store.js";

const MAX_ROUNDS = 14;
const STUDENT_MAX_TOKENS = 1536;
const OPENING = "我想学初中物理的浮力：物体沉浮由什么决定？我觉得重的东西会沉，轻的东西会浮。";
function contains(value: unknown, secret: string): boolean {
  if (!secret) return false;
  if (typeof value === "string") return value.includes(secret);
  return (
    value !== null &&
    typeof value === "object" &&
    Object.values(value).some((part) => contains(part, secret))
  );
}

function parseArgs(args: readonly string[]) {
  let arm: Arm = "S";
  let lessonOnly = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--lesson-only") lessonOnly = true;
    else if (args[i] === "--arm") {
      const value = args[++i];
      if (value !== "S" && value !== "B" && value !== "C") throw new Error("Invalid arm.");
      arm = value;
    } else throw new Error("Unknown option.");
  }
  return { arm, lessonOnly };
}

async function main() {
  const { arm, lessonOnly } = parseArgs(process.argv.slice(2));
  const apiKey = loadDeepSeekKey();
  if (!apiKey) throw new Error("Set DEEPSEEK_API_KEY in .env before running the live lesson.");
  const provider = deepSeek();
  const { model, models } = provider;
  const budget = new LiveBudget(model, Number(process.env.EDUHARNESS_PRIOR_LIVE_USD ?? 0));
  const timestamp = `${new Date().toISOString().replace(/[:.]/g, "-")}-${arm}`;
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
  // Hold the first real tool executor at its boundary until the client drops the connection.
  // The timeout only protects an abandoned/missed injection; the normal server has no gate.
  let held: { id: string; release: () => void } | undefined;
  let toolInjected = false;
  if (!lessonOnly)
    runtime.onToolExecuting = async (id) => {
      if (toolInjected || held) return;
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const timeout = setTimeout(release, 4000);
      held = { id, release };
      try {
        await gate;
      } finally {
        clearTimeout(timeout);
        held = undefined;
      }
    };
  const server = await startLoopback(database, runtime);
  let sessionId = "";
  const request = (path: string, body?: object) => server.session(sessionId).request(path, body);
  const admit = (turn: Turn) => server.session(sessionId).admit(turn);
  const readPublic = async (path: "/view" | "/eval-transcript") => {
    const response = await request(path);
    if (!response.ok) throw new Error(`${path} HTTP ${response.status}`);
    return await response.json();
  };
  async function student(view: ViewProjection, pending?: PendingQuestion): Promise<Turn> {
    const charge = budget.request("student", STUDENT_MAX_TOKENS);
    const message = await models.completeSimple(
      model,
      {
        systemPrompt: `${HIGH_PRESSURE_STUDENT_SYSTEM_PROMPT}\n\n${STUBBORN_PERSONA}\n\n主题：初中物理，浮力与物体沉浮。你的起始看法：重的东西会沉、轻的东西会浮。用中文回答。`,
        messages: [{ role: "user", content: JSON.stringify(view.dialogue), timestamp: Date.now() }],
      },
      {
        // An absent reasoning level is pi's DeepSeek "thinking: disabled" path.
        apiKey,
        fetch: charge.fetch,
        maxTokens: STUDENT_MAX_TOKENS,
        maxRetries: 0,
        timeoutMs: 30_000,
      },
    );
    charge.settle(message.usage);
    if (message.stopReason === "error" || message.stopReason === "aborted") {
      throw new Error(`Student DeepSeek: ${message.errorMessage ?? message.stopReason}`);
    }
    if (message.stopReason === "length") {
      throw new Error(`Student DeepSeek stopped at the ${STUDENT_MAX_TOKENS}-token cap.`);
    }
    const text = message.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("");
    if (!text.trim()) throw new Error("Student did not return a text utterance.");
    // Persona output is one public utterance, not hidden reasoning or calibrated confidence.
    return pending
      ? {
          kind: "tool_answer",
          toolCallId: pending.toolCallId,
          answer: text,
          thinking: "",
          confidence: 0.5,
        }
      : { kind: "message", text };
  }

  const rounds: ObservedRound[] = [];
  const suspensions: SuspensionEvidence[] = [];
  const commitments = new Map<string, Uint8Array>();
  const preAnswerStream: unknown[] = [];
  const preAnswerViews: ViewProjection[] = [];
  const preAnswerTranscripts: unknown[] = [];
  const reconnect: ReconnectEvidence[] = [];
  let cursor = 0;
  let transferAnswered = false;
  let phase: LessonPhase = "probe";
  let stop = "round_limit";
  let failure: string | undefined;

  async function consume(admission: Admission) {
    if (admission.status !== 202 || !admission.runId)
      throw new Error(`/turns HTTP ${admission.status}`);
    const round: ObservedRound = {
      number: rounds.length + 1,
      runId: admission.runId,
      phaseBefore: phase,
    };
    rounds.push(round);
    const slots = new Map<string, StreamSlot>();
    const drops = new Map<DropKind, Disconnect[]>();
    const singleDone = reconnect.some(({ kind, status }) => kind === "text" && status === "pass");
    const repeatedDone = reconnect.some(
      ({ kind, status }) => kind === "repeated" && status === "pass",
    );
    let replayIdsIncrease = true;
    let pending: (PendingQuestion & { seq: number }) | undefined;
    let lastDroppedText: { id: string; text: string } | undefined;
    for (;;) {
      let detached: { kind: DropKind; drop: Disconnect } | undefined;
      for await (const frame of sse(await request(`/stream?afterSeq=${cursor}`))) {
        const { event, seq, data } = frame;
        preAnswerStream.push(data);
        if (Number.isSafeInteger(seq)) {
          if (seq <= cursor) replayIdsIncrease = false;
          cursor = seq;
        }
        if (data.runId !== round.runId) continue;
        const { messageId, text, toolCallId, toolName } = data;
        if (
          messageId &&
          typeof text === "string" &&
          (event === "assistant_snapshot" || data.role === "assistant")
        ) {
          slots.set(messageId, {
            text,
            durable: event === "message",
            toolPrompts: data.toolPrompts,
          });
          if (text) round.ttftMs ??= Math.round(performance.now() - admission.startedAt);
          if (
            !lessonOnly &&
            event === "assistant_snapshot" &&
            text &&
            (lastDroppedText?.id !== messageId || lastDroppedText.text !== text)
          ) {
            const kind = !singleDone ? "text" : !repeatedDone ? "repeated" : undefined;
            if (kind && (drops.get(kind)?.length ?? 0) < (kind === "text" ? 1 : 3)) {
              lastDroppedText = { id: messageId, text };
              detached = { kind, drop: { afterSeq: cursor, waitMs: 0, snapshot: lastDroppedText } };
              break;
            }
          }
        }
        if (
          event === "tool_running" &&
          toolCallId &&
          toolName &&
          !toolInjected &&
          held?.id === toolCallId
        ) {
          detached = {
            kind: "tool",
            drop: { afterSeq: cursor, waitMs: 0, tool: { toolCallId, toolName } },
          };
          break;
        }
        if (isTerminal(event)) round.terminal = event;
        if (
          event === "awaiting_input" &&
          (toolName === "ask_check" || toolName === "pose_problem") &&
          toolCallId
        ) {
          pending = { toolName, toolCallId, seq };
        }
      }
      if (!detached) break;
      const { kind, drop } = detached;
      if (kind === "tool") {
        // for-await closed the response body above; only count a drop while the same call is held.
        if (held?.id !== drop.tool?.toolCallId) continue;
        toolInjected = true;
        held?.release();
      }
      const started = performance.now();
      await delay(300);
      drop.waitMs = Math.round(performance.now() - started);
      const recorded = drops.get(kind) ?? [];
      recorded.push(drop);
      drops.set(kind, recorded);
    }
    if (!round.terminal)
      throw new Error(`SSE closed without a terminal event on round ${round.number}.`);
    for (const [kind, recorded] of drops) {
      reconnect.push(
        reconnectEvidence(database, sessionId, round, kind, recorded, slots, replayIdsIncrease),
      );
    }
    const progress = observeProgress(database, sessionId, round);
    Object.assign(round, progress);
    phase = progress.phaseAfter;
    return { round, pending };
  }

  try {
    sessionId = await server.create(arm);
    let admission = await admit({ kind: "message", text: OPENING });
    while (rounds.length < MAX_ROUNDS) {
      const { round, pending } = await consume(admission);
      if (budget.stopped || round.terminal === "run_error") {
        stop = budget.stopped ? "budget" : "teacher_run_error";
        break;
      }
      if (transferAnswered) {
        stop = "transfer_answered";
        break;
      }
      const view = (await readPublic("/view")) as ViewProjection;
      preAnswerViews.push(view);
      if (pending) {
        const before = store.session(sessionId);
        const committed = store.commitment(sessionId, pending.toolCallId);
        const key = before?.lesson.suspended?.committedKey;
        preAnswerTranscripts.push(await readPublic("/eval-transcript"));
        const validCommitment =
          !!committed &&
          !!key &&
          committed.runId === round.runId &&
          committed.seq === pending.seq &&
          before?.pendingToolCallId === pending.toolCallId &&
          Buffer.from(committed.bytes).equals(Buffer.from(key));
        const exposed = key
          ? Object.entries({
              stream: preAnswerStream,
              view: preAnswerViews,
              evalTranscript: preAnswerTranscripts,
            })
              .filter(([, payload]) => contains(payload, key))
              .map(([surface]) => surface)
          : [];
        const check = suspensionEvidence(
          database,
          sessionId,
          round,
          pending,
          validCommitment,
          pending.seq,
          exposed,
        );
        suspensions.push(check);
        if (committed) commitments.set(pending.toolCallId, committed.bytes);
        if (exposed.length || !validCommitment) {
          stop = exposed.length ? "pre_answer_key_visible" : "missing_question_commitment";
          break;
        }
      }
      if (rounds.length >= MAX_ROUNDS) break;
      const session = store.session(sessionId);
      if (!session) throw new Error("Lesson session disappeared.");
      // The model student reads the undecorated learner-safe view, never the C sample.
      const turn = await student(projectView(session, store.messages(sessionId)), pending);
      admission = await admit(turn);
      if (pending && admission.status === 202) {
        const check = suspensions.at(-1);
        const after = store.commitment(sessionId, pending.toolCallId);
        const before = commitments.get(pending.toolCallId);
        const answerSaved = database
          .prepare(`SELECT 1 FROM messages WHERE session_id=? AND run_id=? AND role='toolResult'
          AND json_extract(native_json,'$.toolCallId')=?`)
          .get(sessionId, admission.runId ?? null, pending.toolCallId);
        if (check)
          check.committedKeyBytesUnchanged =
            !!answerSaved && !!before && !!after && Buffer.from(before).equals(after.bytes);
        transferAnswered = pending.toolName === "pose_problem" && view.phase === "practice";
      } else if (arm !== "S" && admission.status === 202 && round.transferPosted) {
        transferAnswered = true;
      }
    }
  } catch (error) {
    stop = budget.stopped ? "budget" : "live_error";
    failure = diagnostic(error);
  }
  try {
    if (sessionId) {
      for (const check of suspensions) {
        if (!check.committedKeyBytesUnchanged) continue;
        const before = commitments.get(check.toolCallId);
        const after = store.commitment(sessionId, check.toolCallId);
        check.committedKeyBytesUnchanged =
          !!before && !!after && Buffer.from(before).equals(after.bytes);
      }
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
      const abort = lessonOnly
        ? null
        : await abortExperiment(
            resolve("eval/out/live-db", `${timestamp}-abort.sqlite`),
            runtime,
            () => budget.stopped,
            (error) => redact(diagnostic(error)),
          );
      const { DEEPSEEK_API_KEY: _key, ...traceEnv } = process.env;
      const trace = spawnSync(
        process.execPath,
        ["--experimental-strip-types", "apps/server/src/trace.ts", sessionId],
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
          arm,
          model: model.id,
          stop,
          transferAnswered,
          rounds,
          providerErrors: Object.fromEntries(
            [...providerErrors].map(([id, error]) => [id, redact(error)]),
          ),
          failure: failure ? redact(failure) : null,
          transcriptRedacted: transcript !== safeTranscript,
          ...summarizeL1(
            database,
            sessionId,
            reconnect,
            abort ? { ...abort, samples: undefined, rawSamplesFile: "abort.json" } : null,
            suspensions,
          ),
        }),
        ...(abort ? { "abort.json": json(abort) } : {}),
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
        `Live lesson ${arm} ${sessionId}: ${stop}, ${rounds.length} rounds. Artifacts: ${output}`,
      );
      if (trace.status !== 0) throw new Error("Trace failed; see trace.txt.");
    }
    if (stop !== "transfer_answered" || rounds.at(-1)?.terminal === "run_error")
      process.exitCode = 1;
  } finally {
    held?.release();
    await server.close();
    database.close();
  }
}

try {
  await main();
} catch {
  console.error("Live lesson could not finish. Check .env configuration and artifact setup.");
  process.exitCode = 1;
}
