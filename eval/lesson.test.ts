import {
  type Api,
  type AssistantMessage,
  createAssistantMessageEventStream,
  createModels,
  type Model,
  type ToolCall,
} from "@earendil-works/pi-ai";
import { expect, it, vi } from "vitest";
import { LiveBudget } from "../apps/server/src/live-budget.js";
import { runLesson } from "./lesson.js";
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

it.each([true, false])(
  "product trial derives completion from a public close after grading (%s)",
  async (hasFeedback) => {
    const models = createModels();
    const scripts = [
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
      reply([call("graded", "transition_phase", { phase: "practice", checkPassed: true })]),
      reply(hasFeedback ? [text("单位处理正确。到这里我们收课。")] : []),
    ];
    const stream = vi.spyOn(models, "streamSimple").mockImplementation(() => {
      const message = scripts.shift();
      if (!message) throw new Error("Unexpected continuation");
      const events = createAssistantMessageEventStream();
      if (message.stopReason !== "toolUse" && message.stopReason !== "stop")
        throw new Error("Bad fixture");
      events.push({ type: "done", reason: message.stopReason, message });
      return events;
    });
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
      { ...fixture, arm },
      { model, models },
      "unused",
      new LiveBudget(model),
      new Set(),
    );
    expect(stream).not.toHaveBeenCalled();
    expect(plain).toHaveBeenCalledTimes(7);
    expect(lesson).toMatchObject({ stop: "control_complete", rounds: 4 });
    expect(lesson.stages).toBeUndefined();
    expect(lesson.transcript[1]?.text).toBe(`请比较两段读数。${arm === "C" ? `\n${suffix}` : ""}`);
  },
);
