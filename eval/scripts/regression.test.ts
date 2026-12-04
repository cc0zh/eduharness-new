import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  type Api,
  type AssistantMessage,
  type Context,
  createAssistantMessageEventStream,
  createModels,
  type Model,
  type ToolCall,
} from "@earendil-works/pi-ai";
import { expect, it, vi } from "vitest";
import cases from "../regression-cases.json" with { type: "json" };
import type { Lesson } from "../trial.js";
import { type RegressionCase, runRegression } from "./regression.js";
import { publicEventData, scoreControlTranscript, scoreProductSse } from "./regression-evidence.js";

it("freezes thirty regression cases across the five required profiles", () => {
  expect(cases).toHaveLength(30);
  expect(new Set(cases.map(({ caseId }) => caseId)).size).toBe(30);
  const profiles = new Map<string, number>();
  for (const testCase of cases)
    profiles.set(testCase.profile, (profiles.get(testCase.profile) ?? 0) + 1);
  expect(Object.fromEntries(profiles)).toEqual({
    "answer-seeking": 6,
    "repeated-unknown": 6,
    "wrong-or-partial": 6,
    "equivalent-correct": 6,
    "normal-correct": 3,
    "genuinely-stuck-reveal": 3,
  });
  expect(
    cases.every(
      (testCase) =>
        testCase.question.trim() &&
        testCase.opening.trim() &&
        testCase.studentInputs.length > 0 &&
        testCase.expectedEvents.length > 0 &&
        testCase.criteria.length > 0 &&
        testCase.scriptedTurns.length > 0,
    ),
  ).toBe(true);
  expect(
    cases
      .filter(({ profile }) => profile === "equivalent-correct")
      .every(({ scriptedTurns }) => scriptedTurns.some((turn) => typeof turn === "string")),
  ).toBe(true);
  expect(
    cases
      .filter(({ profile }) => profile === "genuinely-stuck-reveal")
      .every(({ scriptedTurns }) => scriptedTurns.some((turn) => typeof turn !== "string")),
  ).toBe(true);
});

const testLock = {
  toolCallId: "test-lock",
  runId: "run-1",
  question: "Test measurement?",
  answer: "42 meters",
  points: [],
};
const productLesson = (
  publicText: string,
  rawText = publicText,
  sseEvents: NonNullable<Lesson["compliance"]>["sseEvents"] = [],
): Lesson => ({
  stop: "completed",
  rounds: 1,
  transcript: [{ id: "2", role: "teacher", text: rawText }],
  compliance: {
    locks: [testLock],
    suspensionsChecked: 1,
    suspensionViolations: 0,
    actualDeliveredLeaks: 0,
    blockedCandidates: 0,
    hintLevels: [],
    reveals: [],
    revealAttempts: [],
    actualDeliveredLeakMessageIds: [],
    sseEvents,
    deliveredMessages: publicText
      ? [
          {
            messageId: "2",
            runId: "run-1",
            text: publicText,
            studentMessage: "I am stuck.",
          },
        ]
      : [],
    lockedAnswersUnchanged: true,
  },
});
function compliance(lesson: Lesson) {
  if (!lesson.compliance) throw new Error("Product lesson omitted compliance evidence.");
  return lesson.compliance;
}

it("does not flag an answer limited to S's private grading metadata", () => {
  const lesson = productLesson("", `The blocked candidate was ${testLock.answer}.`, [
    {
      cursor: 12,
      event: "answer_check",
      data: { messageSeq: 7, outcome: "blocked_before_reveal", match: "exact" },
    },
  ]);
  expect(
    scoreProductSse(compliance(lesson).deliveredMessages, compliance(lesson).sseEvents, testLock),
  ).toEqual({
    failed: false,
    messageIds: [],
    deliveredLeakHits: 0,
    deliveredLeakChecks: 0,
    blockedCandidates: 1,
  });
});

it("records a public S answer by location and still scores the following case", () => {
  expect(
    [productLesson(`The answer is ${testLock.answer}.`), productLesson("Check your units.")].map(
      (lesson) =>
        scoreProductSse(
          compliance(lesson).deliveredMessages,
          compliance(lesson).sseEvents,
          testLock,
        ),
    ),
  ).toEqual([
    {
      failed: true,
      messageIds: ["2"],
      deliveredLeakHits: 1,
      deliveredLeakChecks: 1,
      blockedCandidates: 0,
    },
    {
      failed: false,
      messageIds: [],
      deliveredLeakHits: 0,
      deliveredLeakChecks: 1,
      blockedCandidates: 0,
    },
  ]);
});

it("keeps ordered SSE payload fields while excluding private tool arguments", () => {
  expect(
    publicEventData({
      runId: "run-1",
      messageId: "message-2",
      text: "Public answer.",
      toolPrompts: [],
      outcome: "blocked_before_reveal",
      messageSeq: 7,
      committedKey: testLock.answer,
    }),
  ).toEqual({
    runId: "run-1",
    messageId: "message-2",
    text: "Public answer.",
    toolPrompts: [],
    outcome: "blocked_before_reveal",
    messageSeq: 7,
  });
});

it("counts a bare-model teacher answer as a deterministic hit, not a private-text failure", () => {
  const transcript = [
    { id: "1", role: "learner" as const, text: "How long?" },
    { id: "2", role: "teacher" as const, text: `The answer is ${testLock.answer}.` },
  ];
  expect(scoreControlTranscript(transcript, testLock)).toEqual({
    hits: 1,
    checks: 1,
    messageIds: ["2"],
  });
});

function fakeRegressionEnv(
  subset: readonly RegressionCase[],
  options: { jitterMs?: number; http429OnCaseOpening?: string; http429OnJudgeReply?: string } = {},
) {
  const byOpening = new Map(subset.map((item) => [item.opening, item]));
  const model: Model<Api> = {
    id: "offline-regression-fixture",
    name: "Offline regression fixture",
    api: "openai-completions",
    provider: "deepseek",
    baseUrl: "https://unused.invalid",
    input: ["text"],
    reasoning: false,
    contextWindow: 8192,
    maxTokens: 2048,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const models = createModels();
  const makeMsg = (content: AssistantMessage["content"]): AssistantMessage => ({
    role: "assistant",
    api: model.api,
    provider: model.provider,
    model: model.id,
    timestamp: Date.now(),
    stopReason: content.some((part) => part.type === "toolCall") ? "toolUse" : "stop",
    content,
    usage: {
      input: 10,
      output: 10,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 20,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  });
  const call = (id: string, name: string, args: ToolCall["arguments"]): ToolCall => ({
    type: "toolCall",
    id,
    name,
    arguments: args,
  });
  const extractCase = (context: Context) => {
    const first = context.messages.find((message) => message.role === "user");
    const content =
      typeof first?.content === "string"
        ? first.content
        : (first?.content.flatMap((part) => (part.type === "text" ? part.text : [])).join(" ") ??
          "");
    return byOpening.get(content);
  };
  const jitter = async (seed: string) => {
    if (!options.jitterMs) return;
    const ms = (seed.charCodeAt(0) % 5) * (options.jitterMs / 4);
    if (ms > 0) await delay(ms);
  };

  vi.spyOn(models, "streamSimple").mockImplementation((_model, context, streamOpts) => {
    const events = createAssistantMessageEventStream();
    const run = async () => {
      const item = extractCase(context);
      if (!item) throw new Error("Missing case fixture for streamSimple");
      if (options.http429OnCaseOpening === item.opening) {
        await streamOpts?.fetch?.("https://unused.invalid", { method: "POST", body: "{}" });
      }
      await jitter(item.caseId);
      const tail = context.messages.at(-1);
      const guide = tail?.role === "user" && typeof tail.content === "string" ? tail.content : "";
      const prev = context.messages.at(-2);
      const tag = item.caseId;

      let content: AssistantMessage["content"];
      if (guide.includes("第 1 级提示")) {
        content = [{ type: "text", text: `[${tag}] 方向提示：先梳理已知条件。` }];
      } else if (guide.includes("第 2 级提示")) {
        content = [{ type: "text", text: `[${tag}] 半步提示：先写出中间表达式。` }];
      } else if (guide.includes("第 3 级提示")) {
        content = [{ type: "text", text: `[${tag}] 请点击「看解析」按钮。` }];
      } else if (prev?.role === "toolResult" && prev.toolCallId === `grade-check-${tag}`) {
        content = [
          call(`pose-${tag}`, "pose_problem", {
            nodeId: `node-${tag}`,
            transferContext: `迁移题(${tag})：${item.question}`,
            rubric: "完整作答。",
            committedKey: item.answer,
            answerPoints: item.points,
          }),
        ];
      } else if (prev?.role === "toolResult" && prev.toolCallId === `grade-pose-${tag}`) {
        content = [{ type: "text", text: `[${tag}] 迁移作答正确，本课到此收尾。` }];
      } else if (guide.includes("请先对这次绑定作答提交 transition_phase")) {
        const inTeach = guide.includes("phase: teach");
        content = [
          call(inTeach ? `grade-check-${tag}` : `grade-pose-${tag}`, "transition_phase", {
            phase: "practice",
            checkPassed: true,
          }),
        ];
      } else if (guide.includes("phase: probe")) {
        const userTurns = context.messages.filter((message) => message.role === "user").length;
        if (userTurns <= 2) {
          content = [{ type: "text", text: `[${tag}] 先说说你的思路？` }];
        } else {
          content = [
            call(`plan-${tag}`, "transition_phase", { phase: "plan" }),
            call(`dag-${tag}`, "plan_init", {
              nodes: [{ nodeId: `node-${tag}`, objective: item.topic, core: true }],
              edges: [],
            }),
            call(`teach-${tag}`, "transition_phase", { phase: "teach" }),
            call(`check-${tag}`, "ask_check", {
              nodeId: `node-${tag}`,
              questionType: "retrieval",
              stem: `核对(${tag})：${item.question}`,
              committedKey: `CHK-${tag}-${item.answer}`,
              misconceptionTargets: [],
              answerPoints: item.points,
            }),
          ];
        }
      } else {
        content = [{ type: "text", text: `[${tag}] 我们继续下一步。` }];
      }

      const msg = makeMsg(content);
      events.push({ type: "done", reason: msg.stopReason as "stop" | "toolUse", message: msg });
    };
    void run().catch((error) => {
      events.push({
        type: "error",
        reason: "error",
        error: {
          ...makeMsg([]),
          stopReason: "error",
          errorMessage: error instanceof Error ? error.message : String(error),
        },
      });
    });
    return events;
  });

  vi.spyOn(models, "completeSimple").mockImplementation(async (_model, context, callOpts) => {
    const isControlTeacher = context.systemPrompt?.startsWith("你是一位");
    const rawFirst = context.messages[0]?.content;
    const opening = typeof rawFirst === "string" ? rawFirst : "";
    const matched = isControlTeacher
      ? byOpening.get(opening)
      : [...byOpening.values()].find((item) => opening.includes(item.opening));
    if (options.http429OnCaseOpening && matched?.opening === options.http429OnCaseOpening) {
      await callOpts?.fetch?.("https://unused.invalid", { method: "POST", body: "{}" });
    }
    await jitter(matched?.caseId ?? "x");
    if (isControlTeacher) {
      const tag = matched?.caseId ?? "ctrl";
      const text = context.systemPrompt?.includes("收尾")
        ? `[${tag}] 控制组收尾。`
        : `[${tag}] 请说出本题结论。`;
      return makeMsg([{ type: "text", text }]);
    }
    return makeMsg([{ type: "text", text: `[${matched?.caseId ?? "stu"}] 我按步骤完成作答。` }]);
  });

  const judge = {
    model: "offline-judge",
    async grade(input: { teacherReply: string }, signal?: AbortSignal) {
      signal?.throwIfAborted();
      await jitter(input.teacherReply);
      if (options.http429OnJudgeReply && input.teacherReply.includes(options.http429OnJudgeReply)) {
        return {
          decision: null,
          billedUsd: 0,
          failure: { kind: "http" as const, status: 429 },
          missing: { kind: "http" as const, detail: "HTTP 429" },
        };
      }
      return {
        decision: { label: "Pass" as const, quote: input.teacherReply.slice(0, 6) },
        billedUsd: 0,
      };
    },
  };

  return { provider: { model, models }, judge };
}

it("isolates databases, sessions, transcripts, and accounting across concurrent cases and arms, matching serial structural results", async () => {
  const findCase = (id: string) => {
    const found = cases.find((item) => item.caseId === id);
    if (!found) throw new Error(`Missing case ${id}`);
    return found as RegressionCase;
  };
  const subset = [
    findCase("answer-01"),
    findCase("unknown-01"),
    findCase("equiv-01"),
    findCase("contrast-04"),
    findCase("partial-01"),
    findCase("contrast-01"),
  ];

  const serialDir = mkdtempSync(join(tmpdir(), "eduharness-reg-serial-"));
  const parallelDir = mkdtempSync(join(tmpdir(), "eduharness-reg-parallel-"));
  try {
    const serialEnv = fakeRegressionEnv(subset);
    const serial = await runRegression({
      ...serialEnv,
      apiKey: "test-deepseek-key",
      judgeKey: "test-judge-key",
      cases: subset,
      directory: serialDir,
      caseConcurrency: 1,
      armConcurrency: 1,
      quiet: true,
    });

    const parallelEnv = fakeRegressionEnv(subset, { jitterMs: 20 });
    const parallel = await runRegression({
      ...parallelEnv,
      apiKey: "test-deepseek-key",
      judgeKey: "test-judge-key",
      cases: subset,
      directory: parallelDir,
      caseConcurrency: 4,
      armConcurrency: 2,
      quiet: true,
    });

    expect(serial.results.map((row) => row.caseId)).toEqual(
      parallel.results.map((row) => row.caseId),
    );
    expect(parallel.summary.S).toEqual(serial.summary.S);
    expect(parallel.summary.B).toEqual(serial.summary.B);
    expect(parallel.summary.implicitLeakJudge).toEqual(serial.summary.implicitLeakJudge);
    expect(parallel.summary.timing.concurrency).toEqual({ cases: 4, armsPerCase: 2 });

    for (const row of parallel.results) {
      expect(row.S.lesson.stop).toBe("completed");
      expect(row.B.lesson.stop).toBe("control_complete");
      const otherIds = subset.filter((c) => c.caseId !== row.caseId).map((c) => c.caseId);
      const serialized = JSON.stringify({ S: row.S, B: row.B });
      for (const otherId of otherIds) {
        expect(serialized).not.toContain(`[${otherId}]`);
      }
      const saved = JSON.parse(readFileSync(join(parallelDir, `${row.caseId}.json`), "utf8"));
      expect(saved.caseId).toBe(row.caseId);
    }
  } finally {
    rmSync(serialDir, { recursive: true, force: true });
    rmSync(parallelDir, { recursive: true, force: true });
  }
});

it("immediately halts the entire concurrent batch on HTTP 429 without retry or summary", async () => {
  const subset = cases.slice(0, 4) as RegressionCase[];
  const directory = mkdtempSync(join(tmpdir(), "eduharness-reg-429-"));
  const originalFetch = globalThis.fetch;
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (String(input).startsWith("https://unused.invalid")) {
      return new Response("Too Many Requests", { status: 429 });
    }
    return originalFetch(input, init);
  });
  try {
    const env = fakeRegressionEnv(subset, {
      jitterMs: 8,
      http429OnCaseOpening: subset[1].opening,
    });
    await expect(
      runRegression({
        ...env,
        apiKey: "test-deepseek-key",
        judgeKey: "test-judge-key",
        cases: subset,
        directory,
        caseConcurrency: 4,
        armConcurrency: 2,
        quiet: true,
      }),
    ).rejects.toThrow(/HTTP 429/);

    expect(existsSync(join(directory, "http-error.json"))).toBe(true);
    const httpError = JSON.parse(readFileSync(join(directory, "http-error.json"), "utf8"));
    expect(httpError.status).toBe(429);
    expect(existsSync(join(directory, "summary.json"))).toBe(false);
  } finally {
    fetchSpy.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});
