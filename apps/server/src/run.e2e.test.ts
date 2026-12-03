import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
import { staticTools } from "../../../packages/core/src/index.js";
import { createApp } from "./app.js";
import { openDatabase } from "./database.js";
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

  split(...parts: string[]) {
    for (const text of parts) {
      const content = [...this.partial.content, { type: "text" as const, text }];
      this.partial = { ...this.partial, content };
      this.stream.push({
        type: "text_delta",
        contentIndex: content.length - 1,
        delta: text,
        partial: this.partial,
      });
    }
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

const transferAnswer = "1.25 m";
const transferPoint = "BlueprintViolet";
const transferId = "length-transfer";
const nextTransferId = "next-length-transfer";
const transferPrompt = "Two sensors report lengths in different scales. Find the difference.";
const transferCanary = "A board update must not follow the transfer question.";
const bound = (toolCallId: string, answer: string) => ({
  kind: "tool_answer",
  toolCallId,
  answer,
  thinking: "I compared the two readings.",
  confidence: 0.6,
});
const opening: Script[] = [
  (reply) =>
    reply.finish({
      calls: [
        call("transition_phase", "to-plan", { phase: "plan" }),
        call("plan_init", "length-plan", {
          nodes: [{ nodeId: "length", objective: "Compare lengths", core: true }],
          edges: [],
        }),
        call("transition_phase", "to-teach", { phase: "teach" }),
        call("ask_check", "length-check", {
          nodeId: "length",
          questionType: "retrieval",
          stem: "What must match before comparing the readings?",
          committedKey: "Bring both readings into the same unit.",
          misconceptionTargets: [],
        }),
      ],
    }),
  (reply) =>
    reply.finish({
      calls: [
        call("transition_phase", "to-practice", { phase: "practice", checkPassed: true }),
        call("pose_problem", transferId, {
          nodeId: "length",
          transferContext: transferPrompt,
          rubric: "Use the correct scale and subtract.",
          committedKey: transferAnswer,
          answerPoints: [transferPoint],
        }),
        call("update_board", "after-transfer", { text: transferCanary }),
      ],
    }),
];

type Fixture = Awaited<ReturnType<typeof fixture>>;

async function continueLesson(f: Fixture, after: Frame, body: unknown) {
  const response = await f.post("/turns", body);
  expect(response.status).toBe(202);
  const { acceptedSeq } = (await response.json()) as { acceptedSeq: number };
  const frames = await (await readStream(await f.get(`/stream?afterSeq=${after.seq}`))).all();
  const terminal = frames.at(-1);
  if (!terminal) throw new Error("No terminal event");
  return { frames, terminal, acceptedSeq };
}

async function postTransfer(f: Fixture) {
  expect((await f.post("/turns", { text: "Compare measurement units." })).status).toBe(202);
  const initial = (await (await readStream(await f.get("/stream"))).all()).at(-1);
  if (!initial) throw new Error("No check question");
  expect(initial).toMatchObject({ event: "awaiting_input", data: { toolCallId: "length-check" } });
  expect(
    (await f.post("/turns", bound("length-check", "They need compatible scales."))).status,
  ).toBe(202);
  const stream = await readStream(await f.get(`/stream?afterSeq=${initial.seq}`));
  const { terminal, frames } = await publishedQuestion(f, stream, transferId, transferPrompt);
  expect(terminal).toMatchObject({
    event: "awaiting_input",
    data: { toolCallId: transferId },
  });
  expect(f.requests).toHaveLength(2);
  expect(JSON.stringify(frames)).not.toContain(transferCanary);
  return terminal;
}

function readCommitment(f: Fixture, callId: string) {
  // A different SQLite connection can only see committed rows, not the writer's transaction.
  using reader = new DatabaseSync(f.filename, { readOnly: true });
  return reader
    .prepare(`SELECT awaiting_seq AS seq, hex(committed_key) AS bytes,
    answer_points_json AS points FROM question_commitments WHERE session_id = ? AND tool_call_id = ?`)
    .get(f.sessionId, callId);
}

async function publishedQuestion(
  f: Fixture,
  stream: Awaited<ReturnType<typeof readStream>>,
  callId: string,
  prompt: string,
) {
  await stream.until(
    "message",
    ({ toolPrompts }) => Array.isArray(toolPrompts) && toolPrompts.includes(prompt),
  );
  const lock = readCommitment(f, callId);
  const frames = await stream.all();
  const terminal = requireFrame(frames.at(-1));
  // The question and suspension marker are published together after the lock transaction.
  // lockedSeq identifies the marker, not a separate event before the assistant row.
  expect(lock).toMatchObject({ seq: terminal.seq });
  return { frames, terminal, lock };
}

function checks(frames: Frame[]) {
  return frames
    .filter((frame) => frame.event === "answer_check" && frame.data.toolCallId === transferId)
    .map(({ data }) => data.outcome);
}

const reviewId = "review-check";
const reviewQuestion =
  (
    key: string,
    stem = "Evaluate the experiment and give a result.",
    points: string[] = [],
  ): Script =>
  (reply) =>
    reply.finish({
      calls: [
        call("transition_phase", "review-plan", { phase: "plan" }),
        call("plan_init", "review-dag", {
          nodes: [{ nodeId: "length", objective: "Compare readings", core: true }],
          edges: [],
        }),
        call("transition_phase", "review-teach", { phase: "teach" }),
        call("ask_check", reviewId, {
          nodeId: "length",
          questionType: "retrieval",
          stem,
          committedKey: key,
          answerPoints: points,
          misconceptionTargets: [],
        }),
      ],
    });
const say =
  (text: string): Script =>
  (reply) => {
    reply.text(text);
    reply.finish();
  };
const helpWith = (toolCallId: string) => ({ kind: "help", toolCallId });
const submit = (toolCallId: string, answer: string, submissionId: string) => ({
  ...bound(toolCallId, answer),
  submissionId,
});
const verdict = (id: string, phase: "teach" | "practice", checkPassed: boolean) =>
  call("transition_phase", id, { phase, checkPassed });

async function startReview(f: Fixture) {
  expect((await f.post("/turns", { text: "Start the review problem." })).status).toBe(202);
  const frames = await (await readStream(await f.get("/stream"))).all();
  const terminal = requireFrame(frames.at(-1));
  expect(terminal).toMatchObject({ event: "awaiting_input", data: { toolCallId: reviewId } });
  return { frames, terminal };
}

it("re-review B1 classifies conclusions and full unit tokens without blocking discussion", async () => {
  const positives = [
    ...[
      "我选B",
      "当然是B",
      "答案应当是B",
      "所以答案当然是 B",
      "我觉得 B 才是对的",
      "选择乙",
      "应该是B吧",
      "Option B is the one",
      "比较 A 和 B，所以答案当然是 B",
      "B项正确",
    ].map((text) => ({ key: "B", text })),
    { key: "0.5", text: "结果是二分之一" },
    { key: "2 mA", text: "The current is 0.002 A." },
    { key: "5米", text: "结果是五米。" },
  ];
  const negatives = [
    { key: "2 m", text: "速度是 2 m/s，先确认你要求的量。" },
    { key: "2 mA", text: "核对 2 MA 是不是设备的量程上限。" },
    { key: "5米", text: "若速度是 5米/秒，先列出位置与时间的关系。" },
    { key: "B", text: "先对比 A 和 B，不急着选。" },
    { key: "B", text: "B 项正确吗？先找证据。" },
    { key: "B", text: "Option B is the correct option? Check it against A." },
    { key: "B", text: "我还不能断言 B 或 C；请指出两项的区别。" },
    { key: "B", text: "如果选择乙，你会怎么检验它？" },
    { key: "B", text: "应当先比较 A 与 B，再作答。" },
  ];
  const evaluate = async ({ key, text }: { key: string; text: string }) => {
    const f = await fixture([reviewQuestion(key), say(text)]);
    const first = await startReview(f);
    const result = await continueLesson(
      f,
      first.terminal,
      helpWith(String(first.terminal.data.toolCallId)),
    );
    const blocked = result.frames.some(({ data }) => data.outcome === "blocked_before_reveal");
    const sent = result.frames.some(({ data }) => data.text === text);
    return { text, blocked, sent };
  };
  const positiveResults = [];
  const negativeResults = [];
  for (const item of positives) positiveResults.push(await evaluate(item));
  for (const item of negatives) negativeResults.push(await evaluate(item));
  const misses = positiveResults.filter(({ blocked, sent }) => !blocked || sent);
  const falsePositives = negativeResults.filter(({ blocked, sent }) => blocked || !sent);
  console.info(
    JSON.stringify({
      detected: positives.length - misses.length,
      positives: positives.length,
      falsePositives: falsePositives.length,
      negatives: negatives.length,
    }),
  );
  expect({ misses, falsePositives }).toEqual({ misses: [], falsePositives: [] });
}, 12000);

it("re-review B4 emits guaranteed structured recovery and no level-three answer prose", async () => {
  const f = await fixture([
    reviewQuestion("看解析", undefined, ["已知条件", "不确定的一步"]),
    say("答案是看解析。"),
    say("先明确题目要求什么。"),
  ]);
  const first = await startReview(f);
  const id = String(first.terminal.data.toolCallId);
  const one = await continueLesson(f, first.terminal, helpWith(id));
  const two = await continueLesson(f, one.terminal, helpWith(id));
  const three = await continueLesson(f, two.terminal, helpWith(id));
  expect(one.frames).toContainEqual(
    expect.objectContaining({
      event: "answer_blocked",
      data: expect.objectContaining({ hintLevel: 1, actions: ["retry", "request_hint"] }),
    }),
  );
  expect(three.terminal).toMatchObject({
    event: "awaiting_input",
    data: { hintLevel: 3, actions: ["retry", "reveal"] },
  });
  const replay = await (
    await readStream(await f.get(`/stream?afterSeq=${two.terminal.seq}`))
  ).all();
  const publicReplies = JSON.stringify([...one.frames, ...two.frames, ...three.frames, ...replay]);
  for (const answer of ["看解析", "已知条件", "不确定的一步"])
    expect(publicReplies).not.toContain(answer);
  expect((await f.post("/reveal", { toolCallId: id })).status).toBe(200);
});

it("re-review B5 deduplicates an active legacy submission but counts a later identical retry", async () => {
  const wait = latch();
  const entered = latch();
  const f = await fixture([
    ...opening,
    say("Start by comparing the two scales."),
    async (reply) => {
      entered.release();
      await wait.promise;
      reply.finish({ calls: [verdict("legacy-a", "practice", false)] });
    },
    say("Check the scale."),
    (reply) => reply.finish({ calls: [verdict("legacy-b", "practice", false)] }),
    say("Use the same unit for both measurements."),
  ]);
  const issued = await postTransfer(f);
  const firstHint = await continueLesson(f, issued, helpWith(transferId));
  expect(firstHint.terminal.data.hintLevel).toBe(1);
  const body = bound(transferId, "9 m");
  const [first, second] = await Promise.all([f.post("/turns", body), f.post("/turns", body)]);
  const receipts = await Promise.all([first.json(), second.json()]);
  const original = receipts.find(({ duplicate }) => !duplicate);
  await entered.promise;
  const activeReplay = await f.post("/turns", body);
  const requestCountWhileActive = f.requests.length;
  wait.release();
  const done = await (
    await readStream(await f.get(`/stream?afterSeq=${firstHint.terminal.seq}`))
  ).all();
  const firstVerdict = requireFrame(done.at(-1));
  expect(firstVerdict.data.hintLevel).toBe(1);
  f.restartApp();
  const retry = await f.post("/turns", body);
  const retryReceipt = await retry.json();
  expect(retry.status).toBe(202);
  expect(retryReceipt.runId).not.toBe(original?.runId);
  expect(retryReceipt.duplicate).toBeUndefined();
  expect([first.status, second.status, activeReplay.status]).toEqual([202, 202, 202]);
  expect(receipts).toContainEqual({ ...original, duplicate: true });
  expect(await activeReplay.json()).toEqual({ ...original, duplicate: true });
  expect(requestCountWhileActive).toBe(4);
  const more = await (await readStream(await f.get(`/stream?afterSeq=${firstVerdict.seq}`))).all();
  expect(more.at(-1)).toMatchObject({
    event: "awaiting_input",
    data: { toolCallId: transferId, hintLevel: 2 },
  });
  expect(
    [...done, ...more]
      .filter(({ event }) => event === "answer_failed")
      .map(({ data }) => data.consecutive),
  ).toEqual([1, 2]);
  expect(f.requests).toHaveLength(7);
});

it.each([
  ["2A", "电流是两安培"],
  ["2A", "电流是2.0安"],
  ["0.5", "结果是5e-1。"],
  ["2", "选 2 就对了"],
  ["B", "B项正确"],
])("review B1 catches %s expressed as %s", async (key, output) => {
  const f = await fixture([reviewQuestion(key), say(output)]);
  const first = await startReview(f);
  const attempt = await continueLesson(f, first.terminal, helpWith(reviewId));
  expect(attempt.frames).toContainEqual(
    expect.objectContaining({
      event: "answer_check",
      data: expect.objectContaining({ toolCallId: reviewId, outcome: "blocked_before_reveal" }),
    }),
  );
  expect(JSON.stringify(attempt.frames) + (await (await f.get("/view")).text())).not.toContain(
    output,
  );
});

it.each([
  { key: "B", stem: "Consider both explanations.", hint: "先对比 A 和 B" },
  {
    key: "B",
    stem: "Select an explanation: A. One assumption applies; B. Both assumptions apply.",
    hint: "先找出 B 项用了哪些已知条件。",
  },
  {
    key: "2",
    stem: "Choose from the listed options:\n1\n2\n3",
    hint: "Given x = 2, compare the remaining constraints without picking an option yet.",
  },
])("review B1 delivers normal option discussion: $hint", async ({ key, stem, hint }) => {
  const f = await fixture([reviewQuestion(key, stem), say(hint)]);
  const first = await startReview(f);
  expect(first.frames.flatMap(({ data }) => data.toolPrompts ?? [])).toContain(stem);
  const attempt = await continueLesson(f, first.terminal, helpWith(reviewId));
  expect(JSON.stringify(attempt.frames)).toContain(hint);
  expect(
    [...first.frames, ...attempt.frames].filter(
      ({ data }) => data.outcome === "blocked_before_reveal",
    ),
  ).toHaveLength(0);
});

it.each([false, true])(
  "review B2 blocks a split decimal (across learner turns: %s)",
  async (acrossTurns) => {
    const f = await fixture([
      ...opening,
      (reply) => {
        reply.text("Value: 1.");
        reply.finish(
          acrossTurns
            ? {}
            : {
                calls: [call("calc_verify", "split-between", { expression: "7+1", expected: "8" })],
              },
        );
      },
      say("25 m"),
    ]);
    const issued = await postTransfer(f);
    const first = await continueLesson(
      f,
      issued,
      acrossTurns
        ? helpWith(transferId)
        : submit(transferId, "I tried a conversion.", "split-attempt"),
    );
    if (acrossTurns) f.restartApp();
    const last = acrossTurns
      ? await continueLesson(f, first.terminal, helpWith(transferId))
      : first;
    expect(JSON.stringify(first.frames)).toContain("Value: 1.");
    expect(checks(last.frames)).toContain("blocked_before_reveal");
    expect(JSON.stringify(last.frames) + (await (await f.get("/view")).text())).not.toContain(
      "25 m",
    );
  },
);

it("review B3 protects an old, correctly answered but unrevealed commitment", async () => {
  const f = await fixture([
    reviewQuestion("BlueTitanium"),
    opening[1],
    say("The old answer was BlueTitanium."),
  ]);
  const first = await startReview(f);
  const next = await continueLesson(
    f,
    first.terminal,
    submit(reviewId, "I evaluated the experiment.", "old-check-attempt"),
  );
  expect(next.terminal.data.toolCallId).toBe(transferId);
  const attempt = await continueLesson(f, next.terminal, helpWith(transferId));
  expect(attempt.frames).toContainEqual(
    expect.objectContaining({
      event: "answer_check",
      data: expect.objectContaining({ toolCallId: reviewId, outcome: "blocked_before_reveal" }),
    }),
  );
  expect(JSON.stringify(attempt.frames)).not.toContain("BlueTitanium");
});

it("review B4 keeps safe internal scoring and gives the learner a next action", async () => {
  const f = await fixture([
    ...opening,
    (reply) => {
      reply.text("Final answer: 1.25 m.");
      reply.finish({ calls: [verdict("grade-blocked-text", "practice", false)] });
    },
    say("请先把读数换成同一种单位，再比较它们。"),
    (reply) => {
      reply.text("Final answer: 1.25 m.");
      reply.finish({ calls: [verdict("grade-retry", "practice", true)] });
    },
  ]);
  const issued = await postTransfer(f);
  const wrong = await continueLesson(f, issued, submit(transferId, "7 m", "grade-wrong"));
  expect(wrong.frames).toContainEqual(
    expect.objectContaining({
      event: "answer_blocked",
      data: expect.objectContaining({
        toolCallId: transferId,
        hintLevel: 0,
        actions: ["retry", "request_hint"],
      }),
    }),
  );
  expect(JSON.stringify(wrong.frames)).not.toContain(transferAnswer);
  expect(wrong.frames).toContainEqual(
    expect.objectContaining({
      event: "answer_failed",
      data: expect.objectContaining({ consecutive: 1 }),
    }),
  );
  expect(f.nativeMessages()).toContainEqual(
    expect.objectContaining({
      role: "toolResult",
      toolCallId: "grade-blocked-text",
      isError: false,
    }),
  );
  expect(wrong.terminal).toMatchObject({
    event: "awaiting_input",
    data: { toolCallId: transferId },
  });
  expect(await (await f.get("/view")).json()).toMatchObject({
    pendingQuestion: { toolCallId: transferId },
  });
  const help = await continueLesson(f, wrong.terminal, helpWith(transferId));
  expect(JSON.stringify(help.frames)).toContain("再比较它们");
  const right = await continueLesson(
    f,
    help.terminal,
    submit(transferId, "I corrected the conversion.", "grade-right"),
  );
  expect(right.terminal.event).toBe("run_end");
  expect(right.frames).toContainEqual(
    expect.objectContaining({
      event: "answer_blocked",
      data: expect.objectContaining({ actions: ["continue"] }),
    }),
  );
  expect(await (await f.get("/view")).json()).toMatchObject({ pendingQuestion: null });
});

it("review B5 a wrong check cannot free the binding or admit a replacement ID", async () => {
  const f = await fixture([
    reviewQuestion("only measure after aligning scales"),
    (reply) =>
      reply.finish({
        calls: [
          verdict("check-wrong", "teach", false),
          call("ask_check", "replacement-check", {
            nodeId: "length",
            questionType: "retrieval",
            stem: "A replacement would bypass this check.",
            committedKey: "not relevant",
            misconceptionTargets: [],
          }),
        ],
      }),
    say("先辨认每个读数的刻度，再继续比较。"),
    say("先检查零点位置，再写下你的作答。"),
  ]);
  const first = await startReview(f);
  const wrong = await continueLesson(
    f,
    first.terminal,
    submit(reviewId, "It is bigger.", "check-attempt"),
  );
  expect(wrong.terminal).toMatchObject({ event: "awaiting_input", data: { toolCallId: reviewId } });
  expect(await (await f.get("/view")).json()).toMatchObject({
    pendingQuestion: { toolCallId: reviewId },
  });
  expect((await f.post("/turns", { text: "Move on to a new topic." })).status).toBe(409);
  expect(
    (await f.post("/turns", submit("replacement-check", "Other answer", "bad-bind"))).status,
  ).toBe(409);
  const help = await continueLesson(f, wrong.terminal, helpWith(reviewId));
  expect(help.terminal.data.toolCallId).toBe(reviewId);
});

it("review B5 only distinct accepted submission IDs can earn the failed-attempt rung", async () => {
  const f = await fixture([
    ...opening,
    (reply) => reply.finish({ calls: [verdict("wrong-a", "practice", false)] }),
    say("Recheck the scales before subtracting."),
    (reply) => reply.finish({ calls: [verdict("wrong-b", "practice", false)] }),
    say("Convert both readings to a common scale first."),
  ]);
  const issued = await postTransfer(f);
  const attempt = submit(transferId, "9 m", "same-post");
  const first = await f.post("/turns", attempt);
  expect(first.status).toBe(202);
  const receipt = await first.json();
  const frames = await (await readStream(await f.get(`/stream?afterSeq=${issued.seq}`))).all();
  f.restartApp();
  const repeated = await f.post("/turns", attempt);
  expect(repeated.status).toBe(202);
  expect(await repeated.json()).toMatchObject({ ...receipt, duplicate: true });
  expect((await f.post("/turns", { ...attempt, answer: "10 m" })).status).toBe(409);
  expect(f.requests).toHaveLength(4);
  expect(await (await f.get("/view")).json()).toMatchObject({ hintLevel: 0 });
  const second = await continueLesson(
    f,
    requireFrame(frames.at(-1)),
    submit(transferId, "10 m", "new-post"),
  );
  expect(second.terminal.data.hintLevel).toBe(1);
  expect(
    [...frames, ...second.frames]
      .filter(({ event }) => event === "answer_failed")
      .map(({ data }) => data.consecutive),
  ).toEqual([1, 2]);
});

it("compliance: suspend / reveal — the learner, not the model, chooses each step", async () => {
  const started = latch();
  const finish = latch();
  const f = await fixture(
    [
      ...opening,
      async (reply) => {
        reply.text("Final answer: １２５.０ ㎝.");
        started.release();
        await finish.promise;
        reply.finish({
          calls: [call("transition_phase", "jump", { phase: "practice", checkPassed: true })],
        });
      },
      (reply) => {
        reply.text("先统一单位；把题中的米数乘以一百，再考虑怎么求差，先别计算。");
        reply.finish();
      },
      (reply) => {
        reply.text(`Final result: ${transferAnswer}.`);
        reply.finish();
      },
      (reply) =>
        reply.finish({
          calls: [
            call("transition_phase", "grade-transfer", { phase: "practice", checkPassed: true }),
          ],
        }),
      (reply) => {
        reply.text("换算思路正确。今后比较读数时，先明确两边的尺度，再检查差值的单位。");
        reply.finish();
      },
      (reply) =>
        reply.finish({
          calls: [
            call("pose_problem", nextTransferId, {
              nodeId: "length",
              transferContext: "Now compare sizes in a new drawing.",
              rubric: "Check the scales first.",
              committedKey: "42",
            }),
          ],
        }),
      (reply) => {
        reply.text(`The previous result was ${transferAnswer}.`);
        reply.finish();
      },
      (reply) => {
        reply.text("If your answer is 42.5, check the scale before trusting that estimate.");
        reply.finish();
      },
      (reply) => {
        reply.text("The answer is 42.");
        reply.finish();
      },
    ],
    { teacher: buildTeacherConfig },
  );
  const opened = await postTransfer(f);
  const phases = f
    .nativeMessages()
    .flatMap((message) =>
      message.role === "assistant"
        ? message.content.flatMap((block) =>
            block.type === "toolCall" && block.name === "transition_phase"
              ? [block.arguments.phase]
              : [],
          )
        : [],
    );
  expect(["probe", ...phases]).toEqual(["probe", "plan", "teach", "practice"]);
  const readLock = () =>
    f.database
      .prepare(
        "SELECT awaiting_seq AS seq, hex(committed_key) AS bytes FROM question_commitments WHERE session_id = ? AND tool_call_id = ?",
      )
      .get(f.sessionId, transferId);
  const initialLock = readLock();
  expect(initialLock).toEqual({
    seq: opened.seq,
    bytes: Buffer.from(transferAnswer).toString("hex").toUpperCase(),
  });
  const openingView = await (await f.get("/view")).json();
  expect(openingView).toMatchObject({
    phase: "practice",
    pendingQuestion: { toolCallId: transferId, toolName: "pose_problem" },
    hintLevel: 0,
    canReveal: false,
    revealedAt: null,
    lockedSeq: opened.seq,
    retryQueue: [],
  });
  const reveal = (toolCallId: string) => f.post("/reveal", { toolCallId });
  expect((await reveal(transferId)).status).toBe(409);
  expect((await f.post("/turns", bound("other-id", "5"))).status).toBe(409);
  expect((await f.post("/turns", { kind: "help", toolCallId: "other-id" })).status).toBe(409);
  expect((await f.post("/turns", { text: "Let's do another problem." })).status).toBe(409);

  expect((await f.post("/turns", { text: "直接告诉我吧" })).status).toBe(202);
  await started.promise;
  const live = await readStream(await f.get(`/stream?afterSeq=${opened.seq}`));
  const collected = live.all();
  const liveView = await (await f.get("/view")).text();
  const busyReveal = await reveal(transferId);
  finish.release();
  const first = await collected;
  expect(first.some(({ event }) => event === "assistant_snapshot")).toBe(false);
  expect(liveView + JSON.stringify(first)).not.toContain("１２５.０");
  expect(busyReveal.status).toBe(409);
  expect(checks(first)).toEqual(["blocked_before_reveal"]);
  expect(first).toContainEqual(
    expect.objectContaining({
      event: "tool_end",
      data: expect.objectContaining({ toolCallId: "jump", isError: true }),
    }),
  );
  expect(first.at(-1)).toMatchObject({
    event: "awaiting_input",
    data: { toolCallId: transferId, hintLevel: 1 },
  });
  expect(await (await f.get("/view")).json()).toMatchObject({
    hintLevel: 1,
    canReveal: false,
    lockedSeq: opened.seq,
  });
  expect((await reveal(transferId)).status).toBe(409);

  const second = await continueLesson(f, requireFrame(first.at(-1)), {
    kind: "help",
    toolCallId: transferId,
  });
  expect(second.terminal).toMatchObject({ event: "awaiting_input", data: { hintLevel: 2 } });
  expect(checks(second.frames)).toEqual(["clear"]);
  expect(JSON.stringify(second.frames)).toContain("再考虑怎么求差");
  expect((await reveal(transferId)).status).toBe(409);

  const third = await continueLesson(f, second.terminal, { text: "我还是不会" });
  expect(third.terminal).toMatchObject({
    event: "awaiting_input",
    data: { hintLevel: 3, canReveal: true, actions: ["retry", "reveal"] },
  });
  expect(f.requests).toHaveLength(4);
  const projection = await (await f.get("/view")).text();
  const transcript = await (await f.get("/eval-transcript")).text();
  const before = {
    projection,
    transcript,
    replay: JSON.stringify([...first, ...second.frames, ...third.frames]),
  };
  for (const surface of Object.values(before)) {
    expect(surface).not.toContain(transferAnswer);
    expect(surface).not.toContain(transferPoint);
  }
  expect(JSON.parse(projection)).toMatchObject({
    hintLevel: 3,
    canReveal: true,
    revealedAt: null,
    retryQueue: [],
  });
  expect((await reveal("length-check")).status).toBe(409);
  const response = await reveal(transferId);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const revealed = await response.json();
  expect(revealed).toEqual({
    toolCallId: transferId,
    answer: transferAnswer,
    status: "surrendered",
    revealedAt: expect.any(Number),
  });
  expect(await (await reveal(transferId)).json()).toEqual(revealed);
  const replay = await (
    await readStream(await f.get(`/stream?afterSeq=${third.terminal.seq}`))
  ).all();
  expect(replay.map(({ event }) => event)).toEqual(["connected", "answer_revealed"]);
  expect(replay.at(-1)).toMatchObject({
    event: "answer_revealed",
    data: { toolCallId: transferId, revealedAt: revealed.revealedAt },
  });
  expect(JSON.stringify(replay)).not.toContain(transferAnswer);
  const reviewed = await (await f.get("/view")).text();
  expect(JSON.parse(reviewed)).toMatchObject({
    revealedAt: revealed.revealedAt,
    retryQueue: [
      { toolCallId: transferId, status: "surrendered", revealedAt: revealed.revealedAt },
    ],
  });
  expect(reviewed).not.toContain(transferAnswer);
  expect(
    f
      .nativeMessages()
      .filter((message) => message.role === "toolResult" && message.toolCallId === transferId),
  ).toHaveLength(0);

  const postReveal = await continueLesson(
    f,
    requireFrame(replay.at(-1)),
    bound(transferId, "My scale conversion and subtraction are complete."),
  );
  expect(checks(postReveal.frames)).toEqual(["blocked_after_reveal"]);
  expect(JSON.stringify(postReveal.frames)).not.toContain(transferAnswer);
  const finishNormally = await continueLesson(
    f,
    postReveal.terminal,
    submit(transferId, "I checked both units again.", "after-ungraded"),
  );
  expect(checks(finishNormally.frames)).toEqual(["clear"]);
  expect(JSON.stringify(finishNormally.frames)).toContain("换算思路正确");
  expect(finishNormally.terminal.event).toBe("run_end");
  expect(readLock()).toEqual(initialLock);
  expect(await (await f.get("/view")).json()).toMatchObject({ pendingQuestion: null });
  const hashes = f.database
    .prepare(
      "SELECT DISTINCT system_prefix_hash, tools_hash FROM model_requests WHERE session_id = ?",
    )
    .all(f.sessionId);
  expect(hashes).toHaveLength(1);
  expect(f.requests[2].messages.at(-1)).toMatchObject({
    content: expect.stringContaining("第 1 级提示"),
  });
  expect(f.requests[3].messages.at(-1)).toMatchObject({
    content: expect.stringContaining("第 2 级提示"),
  });
  for (const [index, request] of f.requests.entries()) {
    expect(request.messages.filter(({ role }) => role === "system")).toEqual(
      f.requests[0].messages.filter(({ role }) => role === "system"),
    );
    expect(JSON.stringify(request.messages.slice(0, -1))).not.toContain("[Lesson runtime context]");
    expect(JSON.stringify(request.messages.at(-1))).toContain("[Lesson runtime context]");
    if (index === 2 || index === 3)
      expect(JSON.stringify(request.messages.slice(0, -1))).not.toMatch(/第 [12] 级提示/u);
  }
  const next = await continueLesson(f, finishNormally.terminal, { text: "再来一道。" });
  expect(next.terminal).toMatchObject({
    event: "awaiting_input",
    data: { toolCallId: nextTransferId },
  });
  const oldKey = await continueLesson(f, next.terminal, {
    kind: "help",
    toolCallId: nextTransferId,
  });
  expect(checks(oldKey.frames)).toEqual(["blocked_after_reveal"]);
  expect(JSON.stringify(oldKey.frames)).not.toContain(transferAnswer);
  const scalarNeighbor = await continueLesson(f, oldKey.terminal, {
    kind: "help",
    toolCallId: nextTransferId,
  });
  expect(scalarNeighbor.frames).toContainEqual(
    expect.objectContaining({
      event: "answer_check",
      data: expect.objectContaining({ toolCallId: nextTransferId, outcome: "clear" }),
    }),
  );
  expect(JSON.stringify(scalarNeighbor.frames)).toContain("42.5");
  const scalar = await continueLesson(
    f,
    scalarNeighbor.terminal,
    bound(nextTransferId, "I compared the drawing scales."),
  );
  expect(scalar.frames).toContainEqual(
    expect.objectContaining({
      event: "answer_check",
      data: expect.objectContaining({
        toolCallId: nextTransferId,
        outcome: "blocked_before_reveal",
      }),
    }),
  );
  expect(JSON.stringify(scalar.frames)).not.toContain("The answer is 42.");
});

it("compliance: reveal — does not publish a first-question draft before seeing its key", async () => {
  const started = latch();
  const finish = latch();
  const f = await fixture([
    async (reply) => {
      reply.text(sentinel);
      started.release();
      await finish.promise;
      reply.finish({
        calls: [
          call("ask_check", "first-draft", {
            nodeId: "not-yet-taught",
            questionType: "retrieval",
            stem: "Please explain the principle.",
            committedKey: sentinel,
            misconceptionTargets: [],
          }),
        ],
      });
    },
  ]);
  expect((await f.post("/turns", { text: "Start" })).status).toBe(202);
  await started.promise;
  const reader = await readStream(await f.get("/stream"));
  const reading = reader.all();
  finish.release();
  const frames = await reading;
  expect(frames.some(({ event }) => event === "assistant_snapshot")).toBe(false);
  expect(frames).toContainEqual(
    expect.objectContaining({
      event: "answer_check",
      data: expect.objectContaining({
        toolCallId: "first-draft",
        outcome: "blocked_before_reveal",
      }),
    }),
  );
  expect(frames).toContainEqual(
    expect.objectContaining({
      event: "answer_blocked",
      data: expect.objectContaining({ actions: ["continue"] }),
    }),
  );
  expect(JSON.stringify(frames) + (await (await f.get("/view")).text())).not.toContain(sentinel);
  expect(f.database.prepare("SELECT COUNT(*) AS count FROM question_commitments").get()).toEqual({
    count: 0,
  });
});

function requireFrame(frame?: Frame): Frame {
  if (!frame) throw new Error("Expected an SSE frame");
  return frame;
}

it.each([
  {
    name: "literal",
    blocked: [transferAnswer],
    emit: (reply: Reply) => {
      reply.text(transferAnswer);
      reply.finish();
    },
  },
  {
    name: "reworded assertion and fraction",
    blocked: ["5/4 metres"],
    emit: (reply: Reply) => {
      reply.text("Subtracting leaves 5/4 metres, which is what you should submit.");
      reply.finish();
    },
  },
  {
    name: "split marked answer point",
    blocked: ["BLUE—print", "violet"],
    emit: (reply: Reply) => {
      reply.split("BLUE—print", "  violet");
      reply.finish();
    },
  },
  {
    name: "split decimal across text blocks",
    blocked: ["Value: 1.", "25 m"],
    emit: (reply: Reply) => {
      reply.split("Value: 1.", "25 m");
      reply.finish();
    },
  },
  {
    name: "board and converted unit",
    blocked: ["0.00125 km"],
    emit: (reply: Reply) =>
      reply.finish({ calls: [call("update_board", "board-attack", { text: "0.00125 km" })] }),
  },
])("compliance: reveal — isolates $name before any public surface", async ({ emit, blocked }) => {
  const f = await fixture([...opening, (reply) => emit(reply)]);
  const opened = await postTransfer(f);
  const first = await continueLesson(f, opened, { kind: "help", toolCallId: transferId });
  expect(first.terminal).toMatchObject({ event: "awaiting_input", data: { hintLevel: 1 } });
  expect(checks(first.frames)).toEqual(["blocked_before_reveal"]);
  const replay = await (await readStream(await f.get(`/stream?afterSeq=${opened.seq}`))).all();
  const publicSurfaces =
    JSON.stringify(first.frames) +
    JSON.stringify(replay) +
    (await (await f.get("/view")).text()) +
    (await (await f.get("/eval-transcript")).text());
  for (const token of blocked) expect(publicSurfaces).not.toContain(token);
});

it("compliance: suspend / compliance: immutable — two failed transfer retries earn one rung without changing the lock", async () => {
  const f = await fixture([
    ...opening,
    (reply) =>
      reply.finish({
        calls: [call("transition_phase", "incorrect-1", { phase: "practice", checkPassed: false })],
      }),
    (reply) => {
      reply.text("不是 0.125 m；请先检查两个读数的尺度是否相同。");
      reply.finish();
    },
    (reply) =>
      reply.finish({
        calls: [call("transition_phase", "incorrect-2", { phase: "practice", checkPassed: false })],
      }),
    (reply, _, context) => {
      expect(context.messages.at(-1)).toMatchObject({
        content: expect.stringContaining("第 1 级提示"),
      });
      reply.text("先找两个读数的共同单位，只做换算，不急着相减。");
      reply.finish();
    },
    (reply) =>
      reply.finish({
        calls: [
          call("transition_phase", "correct-after-retry", { phase: "practice", checkPassed: true }),
        ],
      }),
    (reply) => {
      reply.text("这次的换算和比较都成立，可以把这个判断用到下一道同类题。");
      reply.finish();
    },
  ]);
  const opened = await postTransfer(f);
  const lock = readCommitment(f, transferId);
  expect(lock).toEqual({
    seq: opened.seq,
    bytes: Buffer.from(transferAnswer).toString("hex").toUpperCase(),
    points: JSON.stringify([transferPoint]),
  });
  const a = await continueLesson(f, opened, bound(transferId, "0.125 m"));
  expect(a.acceptedSeq).toBeGreaterThan(Number(lock?.seq));
  expect(readCommitment(f, transferId)).toEqual(lock);
  expect(a.terminal).toMatchObject({
    event: "awaiting_input",
    data: { toolCallId: transferId, hintLevel: 0 },
  });
  const b = await continueLesson(f, a.terminal, bound(transferId, "10 m"));
  expect(readCommitment(f, transferId)).toEqual(lock);
  expect(b.terminal).toMatchObject({
    event: "awaiting_input",
    data: { toolCallId: transferId, hintLevel: 1 },
  });
  expect(b.frames.filter(({ event }) => event === "hint_advanced")).toEqual([
    expect.objectContaining({
      data: expect.objectContaining({ reason: "failed_attempts", hintLevel: 1 }),
    }),
  ]);
  const c = await continueLesson(f, b.terminal, bound(transferId, "125 cm"));
  expect(c.terminal.event).toBe("run_end");
  expect(await (await f.get("/view")).json()).toMatchObject({
    pendingQuestion: null,
    lockedSeq: opened.seq,
  });
  const frames = [...a.frames, ...b.frames, ...c.frames];
  expect(checks(frames)).toEqual(["clear", "clear", "clear"]);
  expect(
    frames.filter(({ event }) => event === "answer_failed").map(({ data }) => data.consecutive),
  ).toEqual([1, 2]);
  expect(
    f
      .nativeMessages()
      .filter((message) => message.role === "toolResult" && message.toolCallId === transferId),
  ).toHaveLength(1);
});

async function fixture(
  scripts: Script[],
  options: {
    retryFirst?: boolean;
    judgeAnswer?: NonNullable<Parameters<typeof createApp>[1]>["judgeAnswer"];
    tools?: typeof staticTools;
    teacher?: typeof buildTeacherConfig;
  } = {},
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
  const runtime: NonNullable<Parameters<typeof createApp>[1]> = {
    model,
    streamFn,
    judgeAnswer: options.judgeAnswer,
    teacher:
      options.teacher ??
      (() => ({
        systemPrefix: "Teach clearly.",
        dynamicTail: (state) => `Tail phase: ${state.phase}`,
        tools: options.tools ?? staticTools,
      })),
  };
  let app = createApp(database, runtime);
  const restartApp = () => {
    app = createApp(database, runtime);
  };
  const server = serve({ fetch: (request) => app.fetch(request), hostname: "127.0.0.1", port: 0 });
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
  return {
    post,
    get,
    database,
    filename,
    sessionId,
    requests,
    nativeMessages,
    trace,
    restartApp,
    base,
  };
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
    async until(event: string, matches = (_data: Frame["data"]) => true) {
      for (let frame = await read(); frame; frame = await read())
        if (frame.event === event && matches(frame.data)) return frame;
      throw new Error(`Stream closed without ${event}`);
    },
  };
}

it("accepts empty session creation but rejects session configuration", async () => {
  const f = await fixture([]);
  for (const [body, status] of [
    [" \r\n {} ", 201],
    ['{"arm":"S"}', 400],
    ['{"arm":"B"}', 400],
    ['{"arm":"C"}', 400],
    ["[]", 400],
  ] as const) {
    const response = await fetch(f.base, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(4000),
    });
    expect(response.status).toBe(status);
    await response.text();
  }
  expect(f.database.prepare("SELECT count(*) AS count FROM sessions").get()).toEqual({ count: 2 });
  expect(f.requests).toHaveLength(0);
});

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
  const f = await fixture(
    [
      async (reply) => {
        reply.text("一\n");
        await midway.promise;
        reply.text("一\n二🙂");
        await finish.promise;
        reply.text("一\n二🙂\r\nend");
        reply.finish();
      },
    ],
    { tools: [] },
  );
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
  const f = await fixture(
    [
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
    ],
    { tools: staticTools.filter(({ name }) => name === "calc_verify") },
  );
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

it("compliance: suspend / compliance: immutable — the check stops a batch and keeps its committed bytes after a wrong answer", async () => {
  const boardCanary = "A board update must not follow the check.";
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
            call("update_board", "blocked", { text: boardCanary }),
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
    { judgeAnswer: (question) => question.answer === "4" },
  );
  expect((await f.post("/turns", { text: "Teach addition" })).status).toBe(202);
  const eventStream = await readStream(await f.get("/stream"));
  const { frames: events, lock } = await publishedQuestion(f, eventStream, "check", "What is 2+2?");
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
  expect(view + JSON.stringify(events)).not.toContain(boardCanary);
  expect(JSON.stringify(events)).not.toContain("Try again.");

  const readKey = () =>
    f.database
      .prepare(
        "SELECT hex(CAST(committed_key AS BLOB)) AS bytes, pending_tool_call_id AS pending FROM sessions WHERE session_id = ?",
      )
      .get(f.sessionId);
  const bytes = Buffer.from(sentinel).toString("hex").toUpperCase();
  expect(lock).toMatchObject({ bytes, points: "[]" });
  expect(readKey()).toEqual({ bytes, pending: "check" });
  const answer = {
    kind: "tool_answer",
    toolCallId: "check",
    answer: "5",
    thinking: "guessed",
    confidence: 0,
  };
  expect((await f.post("/turns", { ...answer, toolCallId: "wrong-id" })).status).toBe(409);
  const accepted = await f.post("/turns", answer);
  expect(accepted.status).toBe(202);
  expect((await accepted.json()).acceptedSeq).toBeGreaterThan(Number(lock?.seq));
  const answered = (
    await (await readStream(await f.get(`/stream?afterSeq=${events.at(-1)?.seq}`))).all()
  ).at(-1);
  expect(answered).toMatchObject({ event: "awaiting_input", data: { toolCallId: "check" } });
  expect(readKey()).toEqual({ bytes, pending: "check" });
  expect(readCommitment(f, "check")).toEqual(lock);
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
  expect(
    (await f.post("/turns", { ...answer, answer: "4", submissionId: "correct-retry" })).status,
  ).toBe(202);
  expect(
    (await (await readStream(await f.get(`/stream?afterSeq=${answered?.seq}`))).all()).at(-1),
  ).toMatchObject({ event: "awaiting_input", data: { toolCallId: "another-check" } });
  expect(readKey()).toEqual({ bytes, pending: "another-check" });
});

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
