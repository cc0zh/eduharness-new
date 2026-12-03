import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  createAssistantMessageEventStream,
  type Message,
  type Model,
  type ToolCall,
  type TranscriptContext,
  type Usage,
} from "@earendil-works/pi-ai";
import { serve } from "@hono/node-server";
import { afterEach, expect, it } from "vitest";
import { type LessonState, staticTools } from "../../../packages/core/src/index.js";
import { createApp } from "./app.js";
import { openDatabase } from "./database.js";
import { observeProgress } from "./live-evidence.js";
import { buildTeacherConfig } from "./teacher/index.js";

const sentinel = "private-answer-and-secret-3d34-a\u0308";
const model: Model<Api> = {
  id: "school-script",
  name: "Offline script",
  api: "openai-completions",
  provider: "deepseek",
  baseUrl: "https://unused.invalid",
  input: ["text"],
  reasoning: false,
  contextWindow: 8096,
  maxTokens: 1024,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
const dispose: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of dispose.splice(0)) await close();
});

function latch() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function usage(input: number, cacheRead: number, cacheWrite: number): Usage {
  const output = input > 0 ? 15 : 0;
  return {
    input,
    cacheRead,
    cacheWrite,
    output,
    reasoning: output ? 4 : 0,
    cacheWrite1h: cacheWrite,
    totalTokens: input + cacheRead + cacheWrite + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function call(name: string, id: string, args: ToolCall["arguments"]): ToolCall {
  return { type: "toolCall", name, id, arguments: args };
}

class Reply {
  private partial: AssistantMessage;

  constructor(private readonly stream: AssistantMessageEventStream) {
    this.partial = {
      role: "assistant",
      content: [],
      stopReason: "pending",
      timestamp: Date.now(),
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: usage(0, 0, 0),
    };
    stream.push({ type: "start", partial: this.partial });
  }

  text(text: string) {
    this.partial = { ...this.partial, content: [{ type: "text", text }] };
    this.stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: this.partial });
  }

  finish(options: { calls?: ToolCall[]; tokens?: Usage; stop?: "error" | "aborted" } = {}) {
    const stopReason = options.stop ?? (options.calls?.length ? "toolUse" : "stop");
    const message: AssistantMessage = {
      ...this.partial,
      content: [...this.partial.content, ...(options.calls ?? [])],
      usage: options.tokens ?? this.partial.usage,
      stopReason,
    };
    if (options.stop) {
      this.stream.push({
        type: "error",
        reason: options.stop,
        error: { ...message, errorMessage: sentinel },
      });
    } else if (stopReason !== "error" && stopReason !== "aborted") {
      this.stream.push({ type: "done", reason: stopReason, message });
    }
  }
}

type Script = (
  reply: Reply,
  signal: AbortSignal,
  request: TranscriptContext,
) => void | Promise<void>;

async function fixture(
  scripts: Script[],
  options: { retryFirst?: boolean; judgeIncorrect?: boolean; arm?: "B" | "C" } = {},
) {
  const requests: TranscriptContext[] = [];
  const streamFn: StreamFn = async (requested, context, hooks) => {
    const script = scripts[requests.length];
    requests.push(context);
    if (!script || !hooks?.signal) throw new Error("Unexpected fake model call");
    await hooks.onPayload?.(
      {
        messages: context.messages,
        nested: [
          {
            authorization: sentinel,
            api_key: sentinel,
            token: sentinel,
            secret: sentinel,
            committedKey: sentinel,
          },
        ],
      },
      requested,
    );
    if (options.retryFirst && requests.length === 1) {
      await hooks.onResponse?.({ status: 503, headers: { "request-id": "fake-retry" } }, requested);
    }
    await hooks.onResponse?.(
      {
        status: 200,
        headers: { "x-request-id": `fake-${requests.length}`, authorization: sentinel },
      },
      requested,
    );
    const stream = createAssistantMessageEventStream();
    const reply = new Reply(stream);
    void Promise.resolve(script(reply, hooks.signal, context)).catch(() =>
      reply.finish({ stop: "error" }),
    );
    return stream;
  };
  const directory = mkdtempSync(join(tmpdir(), "edu-server-e2e-"));
  const filename = join(directory, "runtime.sqlite");
  const database = openDatabase(filename);
  const app = createApp(database, {
    model,
    streamFn,
    judgeAnswer: options.judgeIncorrect ? () => false : undefined,
    teacher: (arm) =>
      arm === "S"
        ? {
            arm,
            systemPrefix: "Teach clearly.",
            dynamicTail: (state) => `Tail phase: ${(state as LessonState).phase}`,
            tools: staticTools,
            maskEnabled: true,
            suspensionEnabled: true,
            committedKeyEnabled: true,
          }
        : buildTeacherConfig(arm),
  });
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  dispose.push(async () => {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    if ("closeAllConnections" in server) server.closeAllConnections();
    await closed;
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/sessions`;
  const created = await fetch(base, {
    method: "POST",
    body: options.arm && JSON.stringify({ arm: options.arm }),
    signal: AbortSignal.timeout(4000),
  });
  expect(created.status).toBe(201);
  const { sessionId } = (await created.json()) as { sessionId: string };
  const url = `${base}/${sessionId}`;
  const post = (suffix: string, body?: unknown) =>
    fetch(url + suffix, {
      method: "POST",
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(4000),
    });
  const get = (suffix: string) => fetch(url + suffix, { signal: AbortSignal.timeout(4000) });
  const nativeMessages = (): Message[] =>
    database
      .prepare("SELECT native_json FROM messages WHERE session_id = ? ORDER BY seq")
      .all(sessionId)
      .map((row) => JSON.parse(String(row.native_json)));
  const trace = () =>
    execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        fileURLToPath(new URL("./trace.ts", import.meta.url)),
        sessionId,
      ],
      { env: { ...process.env, DB_PATH: filename }, encoding: "utf8" },
    );

  return { post, get, database, sessionId, requests, nativeMessages, trace };
}

type Frame = { event: string; seq?: number; data: Record<string, unknown> };

async function readStream(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing SSE body");
  const decoder = new TextDecoder();
  let buffer = "";
  const frames: Frame[] = [];

  async function read(): Promise<Frame | undefined> {
    let splitAt = buffer.indexOf("\n\n");
    while (splitAt === -1) {
      const { done, value } = (await reader?.read()) ?? { done: true, value: undefined };
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      splitAt = buffer.indexOf("\n\n");
    }
    const lines = buffer.slice(0, splitAt).split("\n");
    buffer = buffer.slice(splitAt + 2);
    const seq = lines.find((line) => line.startsWith("id: "))?.slice(4);
    const [data, ...extra] = lines.filter((line) => line.startsWith("data: "));
    if (!data || extra.length) throw new Error("Expected one SSE data line per frame");
    const frame = {
      event: lines.find((line) => line.startsWith("event: "))?.slice(7) ?? "",
      seq: seq === undefined ? undefined : Number(seq),
      data: JSON.parse(data.slice(6)),
    };
    frames.push(frame);
    return frame;
  }

  expect((await read())?.event).toBe("connected");
  return {
    frames,
    cancel: () => reader.cancel(),
    async all() {
      while (await read()) {
        /* drain */
      }
      return frames;
    },
    async until(event: string) {
      for (let frame = await read(); frame; frame = await read())
        if (frame.event === event) return frame;
      throw new Error(`Stream closed without ${event}`);
    },
  };
}

it("admits only one of two simultaneous turns, and 202 points at the persisted learner row", async () => {
  const release = latch();
  const f = await fixture([
    async (reply) => {
      await release.promise;
      reply.finish();
    },
  ]);
  const responses = await Promise.all([
    f.post("/turns", { text: "First" }),
    f.post("/turns", { text: "Second" }),
  ]);
  expect(responses.map(({ status }) => status).sort()).toEqual([202, 409]);
  const accepted = (await responses.find(({ status }) => status === 202)?.json()) as {
    runId: string;
    acceptedSeq: number;
  };
  expect(await responses.find(({ status }) => status === 409)?.json()).toEqual({
    activeRunId: accepted.runId,
    status: "running",
  });
  expect(
    f.database.prepare("SELECT seq, role FROM messages WHERE session_id = ?").all(f.sessionId),
  ).toEqual([{ seq: accepted.acceptedSeq, role: "user" }]);
  release.release();
  expect((await (await readStream(await f.get("/stream"))).all()).at(-1)?.event).toBe("run_end");
});

it("detaches and reconnects after 300 ms using replay then a full slot, without dropping a character", async () => {
  const midway = latch();
  const finish = latch();
  const f = await fixture([
    async (reply) => {
      reply.text("一\n");
      await midway.promise;
      reply.text("一\n二🙂");
      await finish.promise;
      reply.text("一\n二🙂\r\nend");
      reply.finish();
    },
  ]);
  const accepted = await f.post("/turns", { text: "Stream it" });
  const { acceptedSeq } = (await accepted.json()) as { acceptedSeq: number };
  const first = await readStream(await f.get("/stream"));
  const initial = await first.until("assistant_snapshot");
  expect(initial.data.text).toBe("一\n");
  await first.cancel();
  midway.release();
  await delay(300);
  const resumed = await readStream(await f.get(`/stream?afterSeq=${acceptedSeq}`));
  expect(resumed.frames).toHaveLength(1);
  const seeded = await resumed.until("assistant_snapshot");
  expect(resumed.frames.map((frame) => frame.event)).toEqual([
    "connected",
    "run_start",
    "assistant_snapshot",
  ]);
  expect(seeded).toMatchObject({ data: { messageId: initial.data.messageId, text: "一\n二🙂" } });
  expect(seeded.seq).toBeUndefined();
  finish.release();
  const frames = await resumed.all();
  const slots = new Map<string, unknown>([[String(initial.data.messageId), initial.data.text]]);
  for (const frame of frames) {
    if (
      frame.event === "assistant_snapshot" ||
      (frame.event === "message" && frame.data.role === "assistant")
    ) {
      slots.set(String(frame.data.messageId), frame.data.text);
    }
  }
  const [assistant] = f.nativeMessages().filter((message) => message.role === "assistant");
  expect(assistant.stopReason).toBe("stop");
  expect([...slots.values()].join("")).toBe(
    assistant.content.map((block) => (block.type === "text" ? block.text : "")).join(""),
  );
  expect(frames.at(-1)?.event).toBe("run_end");
});

it("aborts the provider stream, keeps partial text, and resumes with paired tool history", async () => {
  const aborted = latch();
  const f = await fixture([
    (reply) =>
      reply.finish({
        calls: [call("calc_verify", "completed-call", { expression: "1+1", expected: "2" })],
      }),
    async (reply, signal) => {
      reply.text("半截输出");
      if (!signal.aborted) await once(signal, "abort");
      aborted.release();
      reply.finish({
        stop: "aborted",
        calls: [call("calc_verify", "unexecuted", { expression: "3+3", expected: "6" })],
      });
    },
    (reply) => {
      reply.text("正常继续");
      reply.finish();
    },
  ]);
  const first = await f.post("/turns", { text: "Start" });
  const { runId } = (await first.json()) as { runId: string };
  const stream = await readStream(await f.get("/stream"));
  let partial = await stream.until("assistant_snapshot");
  if (partial.data.text === "") partial = await stream.until("assistant_snapshot");
  expect(partial.data.text).toBe("半截输出");
  const response = await f.post("/abort");
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ activeRunId: runId, status: "aborting" });
  const terminal = await stream.until("run_aborted");
  await aborted.promise;
  expect(f.nativeMessages().at(-1)).toMatchObject({
    stopReason: "aborted",
    content: [{ type: "text", text: "半截输出" }, { id: "unexecuted" }],
  });
  expect(
    f
      .nativeMessages()
      .flatMap((message) => (message.role === "toolResult" ? [message.toolCallId] : [])),
  ).toEqual(["completed-call"]);

  expect((await f.post("/turns", { text: "Next" })).status).toBe(202);
  expect(
    (await (await readStream(await f.get(`/stream?afterSeq=${terminal.seq}`))).all()).at(-1)?.event,
  ).toBe("run_end");
  // Pi's provider conversion discards the aborted assistant, including its calls.
  const messages = f.requests[2].messages.filter(
    (message) => message.role !== "assistant" || message.stopReason !== "aborted",
  );
  const calls = messages.flatMap((message) =>
    message.role === "assistant"
      ? message.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : []))
      : [],
  );
  expect(
    messages.flatMap((message) => (message.role === "toolResult" ? [message.toolCallId] : [])),
  ).toEqual(calls);
});

it("stops after a question even when earlier tools didn't terminate, and preserves the committed key after an answer", async () => {
  const f = await fixture(
    [
      (reply) =>
        reply.finish({
          calls: [
            call("transition_phase", "to-plan", { phase: "plan", checkPassed: true }),
            call("plan_init", "plan", {
              nodes: [{ nodeId: "core1", objective: "Addition", core: true }],
              edges: [],
            }),
            call("transition_phase", "to-teach", { phase: "teach" }),
            call("ask_check", "check", {
              nodeId: "core1",
              questionType: "retrieval",
              stem: "What is 2+2?",
              committedKey: sentinel,
              misconceptionTargets: [],
            }),
            call("calc_verify", "blocked", { expression: "2+2", expected: "4" }),
          ],
        }),
      (reply) => {
        reply.text("Try again.");
        reply.finish();
      },
      (reply) =>
        reply.finish({
          calls: [
            call("ask_check", "another-check", {
              nodeId: "core1",
              questionType: "retrieval",
              stem: "What is 3+3?",
              committedKey: "another-private-answer",
              misconceptionTargets: [],
            }),
          ],
        }),
    ],
    { judgeIncorrect: true },
  );
  expect((await f.post("/turns", { text: "Teach addition" })).status).toBe(202);
  const eventStream = await readStream(await f.get("/stream"));
  const events = await eventStream.all();
  expect(events.at(-1)).toMatchObject({ event: "awaiting_input", data: { toolCallId: "check" } });
  expect(
    events.find((frame) => frame.data.toolCallId === "blocked" && frame.event === "tool_end")?.data
      .isError,
  ).toBe(true);
  expect(f.requests).toHaveLength(1);
  expect(
    events.flatMap(({ event, data }) =>
      event === "tool_end" && data.isError === false ? [data.toolName] : [],
    ),
  ).toEqual(["transition_phase", "plan_init", "transition_phase", "ask_check"]);
  const view = await (await f.get("/view")).text();
  expect(view).toContain("What is 2+2?");
  expect(view + JSON.stringify(events)).not.toContain(sentinel);

  const readKey = () =>
    f.database
      .prepare(
        "SELECT hex(CAST(committed_key AS BLOB)) AS bytes, pending_tool_call_id AS pending FROM sessions WHERE session_id = ?",
      )
      .get(f.sessionId);
  const bytes = Buffer.from(sentinel).toString("hex").toUpperCase();
  expect(readKey()).toEqual({ bytes, pending: "check" });
  const answer = {
    kind: "tool_answer",
    toolCallId: "check",
    answer: "5",
    thinking: "guessed",
    confidence: 0,
  };
  expect((await f.post("/turns", { ...answer, toolCallId: "wrong-id" })).status).toBe(409);
  expect((await f.post("/turns", answer)).status).toBe(202);
  const answered = (
    await (await readStream(await f.get(`/stream?afterSeq=${events.at(-1)?.seq}`))).all()
  ).at(-1);
  expect(answered?.event).toBe("run_end");
  expect(readKey()).toEqual({ bytes, pending: null });
  expect(
    f.requests[1].messages
      .filter((message) => message.role === "system")
      .map((message) => message.content),
  ).toEqual(["Teach clearly."]);
  expect(f.requests[1].messages.at(-1)).toMatchObject({
    role: "user",
    content: "[Lesson runtime context]\nTail phase: teach",
  });
  expect(f.requests[1].messages).toContainEqual(
    expect.objectContaining({
      role: "toolResult",
      toolCallId: "check",
      content: [{ type: "text", text: '{"answer":"5","thinking":"guessed","confidence":0}' }],
    }),
  );
  expect(await (await f.get("/eval-transcript")).text()).toContain("[思路] guessed");
  expect((await f.post("/turns", { text: "One more" })).status).toBe(202);
  expect(
    (await (await readStream(await f.get(`/stream?afterSeq=${answered?.seq}`))).all()).at(-1),
  ).toMatchObject({ event: "awaiting_input", data: { toolCallId: "another-check" } });
  expect(readKey()).toEqual({ bytes, pending: "another-check" });
});

it.each(["B", "C"] as const)(
  "%s requires a real learner turn after posting a core check",
  async (arm) => {
    const transfer = (id: string) =>
      call("pose_problem", id, {
        nodeId: "core",
        transferContext: "Compare two recipes.",
        rubric: "Compare the ratios.",
      });
    const f = await fixture(
      [
        (reply) => reply.finish({ calls: [call("transition_phase", "plan", { phase: "plan" })] }),
        (reply) =>
          reply.finish({
            calls: [
              call("plan_init", "dag", {
                nodes: [{ nodeId: "core", objective: "Compare ratios", core: true }],
                edges: [],
              }),
            ],
          }),
        (reply) => reply.finish({ calls: [call("transition_phase", "teach", { phase: "teach" })] }),
        (reply) =>
          reply.finish({
            calls: [
              call("ask_check", "check", {
                nodeId: "core",
                questionType: "retrieval",
                stem: "Which ratio is larger?",
                misconceptionTargets: [],
              }),
              call("transition_phase", "same-batch", { phase: "practice" }),
            ],
          }),
        (reply) =>
          reply.finish({
            calls: [
              call("transition_phase", "same-turn", { phase: "practice" }),
              transfer("too-early"),
            ],
          }),
        (reply) => reply.finish({ calls: [call("ask_rule", "rule", { nodeId: "core" })] }),
        (reply) =>
          reply.finish({
            calls: [
              call("transition_phase", "accepted-rule", { phase: "teach", ruleExpressed: true }),
            ],
          }),
        (reply) =>
          reply.finish({
            calls: [
              call("transition_phase", "after-turn", { phase: "practice", checkPassed: false }),
            ],
          }),
        (reply) => reply.finish({ calls: [transfer("at-handoff")] }),
        (reply) => reply.finish(),
      ],
      { arm },
    );
    expect((await f.post("/turns", { text: "Teach ratios" })).status).toBe(202);
    const before = await (await readStream(await f.get("/stream"))).all();
    const errors = (frames: Frame[]) =>
      frames.flatMap(({ event, data }) =>
        event === "tool_end" && data.toolName === "transition_phase"
          ? [[data.toolCallId, data.isError]]
          : [],
      );
    expect(errors(before)).toEqual([
      ["plan", false],
      ["teach", false],
      ["same-batch", true],
      ["same-turn", true],
    ]);
    expect(before.at(-1)?.event).toBe("run_end");
    expect(await (await f.get("/view")).json()).toMatchObject({ phase: "teach" });
    expect(
      observeProgress(f.database, f.sessionId, {
        number: 1,
        runId: String(before.at(-1)?.data.runId),
        phaseBefore: "probe",
      }).transferPosted,
    ).toBe(false);

    expect(
      (await f.post("/turns", { text: "I compare by making the denominators equal." })).status,
    ).toBe(202);
    const after = await (
      await readStream(await f.get(`/stream?afterSeq=${before.at(-1)?.seq}`))
    ).all();
    expect(errors(after)).toEqual([
      ["accepted-rule", false],
      ["after-turn", false],
    ]);
    expect(after.at(-1)?.event).toBe("run_end");
    expect(await (await f.get("/view")).json()).toMatchObject({ phase: "practice" });
    expect(
      observeProgress(f.database, f.sessionId, {
        number: 2,
        runId: String(after.at(-1)?.data.runId),
        phaseBefore: "teach",
      }).transferPosted,
    ).toBe(true);
  },
);

it("prints sequence-ordered L1 evidence, aggregates round-two tokens, and never emits the sentinel", async () => {
  const f = await fixture(
    [
      (reply) => reply.finish({ tokens: usage(100, 0, 0) }),
      (reply) =>
        reply.finish({
          calls: [call("calc_verify", "cache-call", { expression: "1+1", expected: "2" })],
          tokens: usage(20, 80, 0),
        }),
      (reply) => reply.finish({ tokens: usage(20, 820, 60) }),
      (reply) => reply.finish({ stop: "error" }),
    ],
    { retryFirst: true },
  );

  async function turn(text: string, afterSeq: number, terminal = "run_end") {
    expect((await f.post("/turns", { text })).status).toBe(202);
    const frames = await (await readStream(await f.get(`/stream?afterSeq=${afterSeq}`))).all();
    expect(frames.at(-1)?.event).toBe(terminal);
    return frames.at(-1)?.seq ?? 0;
  }
  expect(f.trace()).toContain("L1 static_prefix: unknown");
  const first = await turn(sentinel, 0);
  const second = await turn("Round two", first);
  const output = f.trace();
  expect(output).toContain("L1 static_prefix: PASS");
  expect(output).toContain("L1 rt_cache_hit_rate: 90.00% PASS");
  expect(output).not.toContain(sentinel);
  const timeline = output
    .split(/\r?\n/)
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
  const seqs = timeline.map(({ seq }) => seq);
  expect(seqs).toEqual([...new Set(seqs)].sort((a, b) => a - b));
  expect(timeline.filter((row) => row.kind === "model_request")).toMatchObject([
    {
      round: 1,
      retryIndex: 0,
      outcome: "error",
      httpStatus: 503,
      providerRequestId: "fake-retry",
      usageSource: "missing",
    },
    {
      round: 1,
      retryIndex: 1,
      outcome: "ok",
      httpStatus: 200,
      providerRequestId: "fake-1",
      outputTokens: 15,
    },
    { round: 2, retryIndex: 0, inputTokens: 20, cacheReadTokens: 80 },
    { round: 2, retryIndex: 0, cacheWriteTokens: 60, outputTokens: 15 },
  ]);
  await turn("Round three", second, "run_error");
  const artifacts = JSON.stringify([
    f.database.prepare("SELECT * FROM model_requests").all(),
    f.database.prepare("SELECT * FROM run_telemetry").all(),
  ]);
  expect(artifacts).not.toContain(sentinel);
  const incomplete = f.trace();
  expect(incomplete).not.toContain(sentinel);
  expect(incomplete).toContain("L1 rt_cache_hit_rate: incomplete");
});
