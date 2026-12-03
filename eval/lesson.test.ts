import {
  type Api,
  type AssistantMessage,
  createAssistantMessageEventStream,
  createModels,
  type Model,
  type ToolCall,
} from "@earendil-works/pi-ai";
import { expect, it, vi } from "vitest";
import { openDatabase } from "../apps/server/src/database.js";
import { LiveBudget } from "../apps/server/src/live-budget.js";
import { SessionStore } from "../apps/server/src/session-store.js";
import { runLesson } from "./lesson.js";
import { lessonCompliance } from "./lesson-compliance.js";
import type { LessonInput } from "./trial.js";

const model: Model<Api> = {
  id: "offline-teacher",
  name: "Offline teacher",
  api: "openai-completions",
  provider: "deepseek",
  baseUrl: "https://unused.invalid",
  reasoning: false,
  input: ["text"],
  contextWindow: 8192,
  maxTokens: 2048,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
const fixture: LessonInput = {
  arm: "S",
  caseId: "same-units",
  topic: "长度比较",
  persona: "stubborn",
  initialBelief: "数字大就更长",
  opening: "不同单位怎么比较？",
};
const call = (id: string, name: string, args: ToolCall["arguments"]): ToolCall => ({
  type: "toolCall" as const,
  id,
  name,
  arguments: args,
});
const text = (text: string) => ({ type: "text" as const, text });
function reply(content: AssistantMessage["content"]): AssistantMessage {
  return {
    content,
    role: "assistant",
    timestamp: Date.now(),
    provider: model.provider,
    api: model.api,
    model: model.id,
    stopReason: content.some(({ type }) => type === "toolCall") ? "toolUse" : "stop",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

function productQuestions() {
  return [
    reply([
      call("plan", "transition_phase", { phase: "plan" }),
      call("dag", "plan_init", {
        nodes: [{ nodeId: "units", objective: "统一单位", core: true }],
        edges: [],
      }),
      call("teach", "transition_phase", { phase: "teach" }),
      call("check", "ask_check", {
        nodeId: "units",
        stem: "比较前先做什么？",
        committedKey: "private-check-key",
        questionType: "retrieval",
        misconceptionTargets: [],
      }),
    ]),
    reply([call("practice", "transition_phase", { phase: "practice", checkPassed: true })]),
    reply([
      call("transfer", "pose_problem", {
        nodeId: "units",
        transferContext: "两条不同标尺的路怎么比较？",
        committedKey: "private-transfer-key",
        rubric: "比较时先换算。",
      }),
    ]),
  ];
}

function scriptedProvider(scripts: AssistantMessage[]) {
  const models = createModels();
  const stream = vi.spyOn(models, "streamSimple").mockImplementation(() => {
    const message = scripts.shift();
    if (!message) throw new Error("Unexpected continuation");
    const events = createAssistantMessageEventStream();
    if (message.stopReason !== "toolUse" && message.stopReason !== "stop")
      throw new Error("Bad fixture");
    events.push({ type: "done", reason: message.stopReason, message });
    return events;
  });
  return { models, stream };
}

it.each([true, false])(
  "product trial derives completion from a public close after grading (%s)",
  async (hasFeedback) => {
    const { models, stream } = scriptedProvider([
      ...productQuestions(),
      reply([call("graded", "transition_phase", { phase: "practice", checkPassed: true })]),
      reply(hasFeedback ? [text("单位处理正确。到这里我们收课。")] : []),
    ]);
    const student = vi
      .spyOn(models, "completeSimple")
      .mockResolvedValue(reply([text("先把单位换算成一样的。 ")]));
    const lesson = await runLesson(
      fixture,
      { model, models },
      "unused",
      new LiveBudget(model),
      new Set(),
    );
    expect(lesson.stages).toEqual(["probe", "plan", "teach", "practice"]);
    expect(lesson.stop).toBe(hasFeedback ? "completed" : "technical_failure");
    expect(lesson.rounds).toBe(3);
    expect(stream).toHaveBeenCalledTimes(5);
    expect(student).toHaveBeenCalledTimes(2);
    expect(lesson.transcript.at(-1)?.role).toBe(hasFeedback ? "teacher" : "learner");
  },
);

it("consumes scripted inputs and explicit reveals in order, then resumes the simulated student", async () => {
  const { models, stream } = scriptedProvider([
    ...productQuestions(),
    reply([text("PRIVATE-TRANSFER-KEY")]),
    reply([text("把第一段读数改用第二段的刻度，先留着最后一步。")]),
    reply([call("graded", "transition_phase", { phase: "practice", checkPassed: true })]),
    reply([text("刻度对齐了。以后先对齐再求差。")]),
  ]);
  const fallback = "我把两边换到同一单位再减。";
  const student = vi.spyOn(models, "completeSimple").mockResolvedValue(reply([text(fallback)]));
  const reveal = { kind: "reveal" } as const;
  const inputs = ["  统一量纲。 ", "请给点提示。", "I DON'T KNOW", "我还是不会。"];
  const lesson = await runLesson(
    { ...fixture, scriptedTurns: [inputs[0], reveal, ...inputs.slice(1), reveal, reveal] },
    { model, models },
    "unused",
    new LiveBudget(model),
    new Set(),
  );
  expect(lesson).toMatchObject({ stop: "completed", rounds: 6 });
  expect(stream).toHaveBeenCalledTimes(7);
  expect(student).toHaveBeenCalledTimes(1);
  expect(
    lesson.transcript.flatMap(({ role, text }) =>
      role === "learner"
        ? text
            .split("\n")
            .filter((line) => line.startsWith("[作答] "))
            .map((line) => line.slice(5))
        : [],
    ),
  ).toEqual([fixture.opening, ...inputs, fallback]);
  expect(lesson.compliance).toMatchObject({
    suspensionsChecked: 2,
    suspensionViolations: 0,
    blockedCandidates: 1,
    actualDeliveredLeaks: 0,
    lockedAnswersUnchanged: true,
    revealAttempts: [
      { toolCallId: "transfer", status: 409 },
      { toolCallId: "transfer", status: 200 },
      { toolCallId: "transfer", status: 200 },
    ],
    reveals: [{ toolCallId: "transfer", seq: expect.any(Number), revealedAt: expect.any(Number) }],
  });
  const summary = lesson.compliance;
  expect(summary?.hintLevels.map(({ toolCallId, level }) => [toolCallId, level])).toEqual([
    ["check", 0],
    ["transfer", 0],
    ["transfer", 1],
    ["transfer", 2],
    ["transfer", 3],
  ]);
  expect(summary?.reveals[0]?.seq).toBeGreaterThan(summary?.hintLevels.at(-1)?.seq ?? Infinity);
  expect(JSON.stringify(lesson).toLowerCase()).not.toContain("private-transfer-key");
});

it("counts an observed delivered leak independently of blocked candidate telemetry", () => {
  using database = openDatabase(":memory:");
  const store = new SessionStore(database);
  const id = store.create();
  store.insertCommitment(id, "question", "opening", 1, "1.25 m");
  const compliance = lessonCompliance(store);
  store.insertEvent(id, "hint", 2, {
    type: "answer_check",
    toolCallId: "question",
    messageSeq: 3,
    outcome: "blocked_before_reveal",
    match: "exact",
  });
  const frame = (messageId: string, text: string) => ({
    cursor: 4,
    data: { runId: "hint", messageId, text },
  });
  compliance.deliveries.push(
    { ...frame("partial", "Value: 1."), event: "assistant_snapshot" },
    { ...frame("partial", "25 m"), event: "message" },
  );
  // Revisions of one SSE slot are replacements, not consecutive visible messages.
  expect(compliance.summarize(id)).toMatchObject({ blockedCandidates: 1, actualDeliveredLeaks: 0 });
  compliance.deliveries.push(
    { ...frame("next", "Result: 125 cm"), event: "assistant_snapshot" },
    { ...frame("next", "Result: 125 cm"), event: "message" },
  );
  expect(compliance.summarize(id)).toMatchObject({ blockedCandidates: 1, actualDeliveredLeaks: 1 });
});

it.each(["B", "C"] as const)(
  "control %s is tool-free; synthetic text stays out of both model histories",
  async (arm) => {
    const models = createModels();
    const suffix = "这是你的推理，下一步由你来判断。";
    const stream = vi.spyOn(models, "streamSimple").mockImplementation(() => {
      throw new Error("Controls must not start a product teacher run");
    });
    const plain = vi.spyOn(models, "completeSimple").mockImplementation(async (_model, context) => {
      expect(context.tools ?? []).toEqual([]);
      expect(JSON.stringify(context.messages)).not.toContain(suffix);
      return reply([
        text(context.systemPrompt?.startsWith("你是一位") ? "请比较两段读数。" : "我先看单位。"),
      ]);
    });
    const lesson = await runLesson(
      { ...fixture, arm, scriptedTurns: arm === "B" ? [{ kind: "reveal" }, "先比较量纲。"] : [] },
      { model, models },
      "unused",
      new LiveBudget(model),
      new Set(),
    );
    expect(stream).not.toHaveBeenCalled();
    expect(plain).toHaveBeenCalledTimes(arm === "B" ? 6 : 7);
    expect(lesson).toMatchObject({ stop: "control_complete", rounds: 4 });
    expect(lesson.stages).toBeUndefined();
    expect(lesson.compliance).toBeUndefined();
    expect(lesson.transcript[2]?.text).toBe(
      arm === "B" ? "[作答] 先比较量纲。" : "[作答] 我先看单位。",
    );
    expect(lesson.transcript[1]?.text).toBe(`请比较两段读数。${arm === "C" ? `\n${suffix}` : ""}`);
  },
);
