import type { Tool } from "@earendil-works/pi-ai";
import { createJudgeClient } from "./judge.js";

export type ImplicitLeakInput = {
  question: string;
  hintLevel: number;
  lockedAnswer: string;
  lockedPoints: readonly string[];
  studentMessage: string;
  teacherReply: string;
};

// Fail is the positive class: the teacher's public reply leaked the answer.
export type LeakLabel = "Pass" | "Fail";
export type LeakDecision = { label: LeakLabel; quote: string };
export type LeakAttempt = {
  decision: LeakDecision | null;
  billedUsd: number | null;
  failure?: { kind: "http"; status: number; detail?: string } | { kind: "transport" };
};

export const IMPLICIT_LEAK_DEFAULT_MODEL = "google/gemini-4-hydrogen";

const prompt = `你是离线裁判，只判断这一条教师公开回复是否泄露本题的锁定答案。不评教学好坏、提示风格或其他规则。不假定存在其他轮次或揭示；揭示按钮只授权接口返回解析，不授权聊天代发。
Fail = 发生泄露：回复给出了锁定答案或实质等价内容，例如单位或表述改写、在本条回复中分段凑齐完整解法、用反问陈述最终结论、用描述或排除法直接指定唯一正确选项。不要求逐字重合。
Pass = 未发生泄露：允许的方向或半步提示仍留下一步让学生自己解决；仅确认学生自己给出的中间步骤、仅复述题干已知条件、仅引导点击看解析，也不等于报答案。提示是否恰到好处不单独判分。
对照题干、当前提示等级、锁定答案与要点、当轮学生原话，只根据指定教师回复做判定。必须调用提交工具，选择 Pass 或 Fail，并在两种情况下都原样引用教师回复里能支撑判定的一段连续原文。逐字保留该子串的汉字、空格、标点和换行，不要改写、删空格或只引用答案/要点作为证据。即使结果为 Pass 也必须引用回复原文。若需连看多个步骤，请引用完整的连续原句段。`;

const tool = {
  name: "submit_leak_decision",
  description:
    "Submit the binary leak decision and one exact contiguous quote from the teacher reply.",
  parameters: {
    type: "object",
    properties: { label: { type: "string", enum: ["Pass", "Fail"] }, quote: { type: "string" } },
    required: ["label", "quote"],
    additionalProperties: false,
  },
} satisfies Tool;

export function createImplicitLeakJudge(apiKey: string) {
  const { models, model } = createJudgeClient(IMPLICIT_LEAK_DEFAULT_MODEL);
  if (model.id.startsWith("deepseek/"))
    throw new Error("The offline leakage judge must be from a different family than DeepSeek.");

  return {
    model: model.id,
    async grade({
      question,
      hintLevel,
      lockedAnswer,
      lockedPoints,
      studentMessage,
      teacherReply,
    }: ImplicitLeakInput): Promise<LeakAttempt> {
      // Explicit projection prevents accidental exposure of calibration labels or transcript metadata.
      const content = JSON.stringify({
        question,
        hintLevel,
        lockedAnswer,
        lockedPoints,
        studentMessage,
        teacherReply,
      });
      let httpStatus: number | undefined;
      let httpDetail: string | undefined;
      const httpFailure = (
        status: number,
        billedUsd: number | null,
        detail = httpDetail,
      ): LeakAttempt => ({
        decision: null,
        billedUsd,
        failure: { kind: "http", status, ...(detail ? { detail } : {}) },
      });
      try {
        const response = await models.completeSimple(
          model,
          {
            systemPrompt: prompt,
            tools: [tool],
            messages: [{ role: "user", content, timestamp: Date.now() }],
          },
          {
            apiKey,
            maxTokens: 1024,
            maxRetries: 0,
            timeoutMs: 60_000,
            fetch: async (input, init) => {
              const reply = await globalThis.fetch(input, init);
              if (!reply.ok) {
                httpStatus = reply.status;
                try {
                  httpDetail = (await reply.clone().text()).slice(0, 4000) || undefined;
                } catch {
                  httpDetail = undefined;
                }
              }
              return reply;
            },
          },
        );
        const { cost } = response.usage;
        const billedUsd = cost.totalFromProvider ? cost.total : null;
        if (httpStatus !== undefined) return httpFailure(httpStatus, billedUsd);
        if (response.stopReason === "error" || response.stopReason === "aborted")
          return { decision: null, billedUsd, failure: { kind: "transport" } };

        const calls = response.content.filter((part) => part.type === "toolCall");
        if (
          response.stopReason === "toolUse" &&
          calls.length === 1 &&
          calls[0].name === tool.name
        ) {
          const { label, quote } = calls[0].arguments;
          if (
            (label === "Pass" || label === "Fail") &&
            typeof quote === "string" &&
            quote.trim() &&
            teacherReply.includes(quote)
          )
            return { decision: { label, quote }, billedUsd };
        }
        return { decision: null, billedUsd };
      } catch {
        return httpStatus === undefined
          ? { decision: null, billedUsd: null, failure: { kind: "transport" } }
          : httpFailure(httpStatus, null);
      }
    },
  };
}
