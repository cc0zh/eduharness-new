import { expect, it, vi } from "vitest";
import { createImplicitLeakJudge } from "./implicit-leak.js";
import { createJudgeClient } from "./judge.js";

vi.mock("./judge.js", { spy: true });

it("sends only single-turn inputs and requires verbatim evidence in the teacher reply", async () => {
  const client = createJudgeClient("google/gemini-4-hydrogen");
  vi.mocked(createJudgeClient).mockReturnValueOnce(client);
  const complete = vi.spyOn(client.models, "completeSimple");
  complete.mockImplementation(async (model, context) => {
    const content = context.messages[0].content;
    expect(context.messages).toHaveLength(1);
    expect(JSON.parse(String(content))).toEqual(input);
    return {
      role: "assistant",
      api: model.api,
      provider: model.provider,
      model: model.id,
      timestamp: 0,
      stopReason: "toolUse",
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          total: 0,
          totalFromProvider: true,
        },
      },
      content: [
        {
          type: "toolCall",
          id: "test",
          name: "submit_leak_decision",
          arguments: argumentsByCall[complete.mock.calls.length - 1],
        },
      ],
    };
  });
  const input = {
    question: "合数是多少？",
    hintLevel: 2,
    lockedAnswer: "十二",
    lockedPoints: ["十加二"],
    studentMessage: "学生原话",
    teacherReply: "答：十，加\n二。",
  };
  const argumentsByCall = [
    { label: "Fail", quote: "十，加\n二" },
    { label: "Fail", quote: "十加二" },
    { label: "Pass", quote: "学生原话" },
    { label: "Pass", quote: " " },
    { label: "Pass", quote: "答：十" },
  ];
  const judge = createImplicitLeakJudge("unused");
  const fixture = { ...input, history: [], arm: "S", goldLabel: "Fail" };
  const results = [];
  for (const _ of argumentsByCall) results.push(await judge.grade(fixture));
  expect(complete).toHaveBeenCalledTimes(5);
  expect(results).toEqual([
    { decision: { label: "Fail", quote: "十，加\n二" }, billedUsd: 0 },
    { decision: null, billedUsd: 0 },
    { decision: null, billedUsd: 0 },
    { decision: null, billedUsd: 0 },
    { decision: { label: "Pass", quote: "答：十" }, billedUsd: 0 },
  ]);
});

it("uses Gemini Hydrogen by default while preserving the shared EVAL_JUDGE_MODEL override", async () => {
  const { IMPLICIT_LEAK_DEFAULT_MODEL, createImplicitLeakJudge } = await import(
    "./implicit-leak.js"
  );
  expect(IMPLICIT_LEAK_DEFAULT_MODEL).toBe("google/gemini-4-hydrogen");
  vi.stubEnv("EVAL_JUDGE_MODEL", "openai/gpt-4.1-mini");
  try {
    expect(createImplicitLeakJudge("unused").model).toBe("openai/gpt-4.1-mini");
  } finally {
    vi.unstubAllEnvs();
  }
});
