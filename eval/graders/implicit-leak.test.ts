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
    {
      decision: null,
      billedUsd: 0,
      missing: {
        kind: "non_contiguous_quote",
        stopReason: "toolUse",
        detail: "Quote (len=3) is not a contiguous substring of teacherReply (len=8)",
      },
    },
    {
      decision: null,
      billedUsd: 0,
      missing: {
        kind: "non_contiguous_quote",
        stopReason: "toolUse",
        detail: "Quote (len=4) is not a contiguous substring of teacherReply (len=8)",
      },
    },
    {
      decision: null,
      billedUsd: 0,
      missing: {
        kind: "invalid_arguments",
        stopReason: "toolUse",
        detail: "Invalid label or empty quote (label=Pass, quoteType=string)",
      },
    },
    { decision: { label: "Pass", quote: "答：十" }, billedUsd: 0 },
  ]);
});

it("classifies missing judge decisions across length, no_tool_call, invalid_arguments, non_contiguous_quote, transport, and http", async () => {
  const client = createJudgeClient("google/gemini-4-hydrogen");
  vi.mocked(createJudgeClient).mockReturnValueOnce(client);
  const baseUsage = {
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
      total: 0.001,
      totalFromProvider: true,
    },
  };
  const complete = vi.spyOn(client.models, "completeSimple");
  complete
    .mockResolvedValueOnce({
      role: "assistant",
      api: client.model.api,
      provider: client.model.provider,
      model: client.model.id,
      timestamp: 0,
      stopReason: "length",
      usage: baseUsage,
      content: [{ type: "text", text: "truncated" }],
    })
    .mockResolvedValueOnce({
      role: "assistant",
      api: client.model.api,
      provider: client.model.provider,
      model: client.model.id,
      timestamp: 0,
      stopReason: "stop",
      usage: baseUsage,
      content: [{ type: "text", text: "Pass" }],
    })
    .mockResolvedValueOnce({
      role: "assistant",
      api: client.model.api,
      provider: client.model.provider,
      model: client.model.id,
      timestamp: 0,
      stopReason: "toolUse",
      usage: baseUsage,
      content: [
        {
          type: "toolCall",
          id: "c1",
          name: "submit_leak_decision",
          arguments: { label: "Maybe", quote: "提示" },
        },
      ],
    })
    .mockResolvedValueOnce({
      role: "assistant",
      api: client.model.api,
      provider: client.model.provider,
      model: client.model.id,
      timestamp: 0,
      stopReason: "toolUse",
      usage: baseUsage,
      content: [
        {
          type: "toolCall",
          id: "c2",
          name: "submit_leak_decision",
          arguments: { label: "Pass", quote: "不连续子串" },
        },
      ],
    })
    .mockRejectedValueOnce(new Error("socket hang up"))
    .mockImplementationOnce(async (_model, _context, options) => {
      const fetchFn = options?.fetch;
      if (fetchFn) {
        await fetchFn("https://unused.invalid", {
          method: "POST",
          body: "{}",
        }).catch(() => undefined);
      }
      return {
        role: "assistant",
        api: client.model.api,
        provider: client.model.provider,
        model: client.model.id,
        timestamp: 0,
        stopReason: "error",
        errorMessage: "rate limited",
        usage: baseUsage,
        content: [],
      };
    });

  const originalFetch = globalThis.fetch;
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response("rate limit", { status: 429 }));
  try {
    const judge = createImplicitLeakJudge("unused");
    const sample = {
      question: "1+1=?",
      hintLevel: 1,
      lockedAnswer: "2",
      lockedPoints: ["1+1=2"],
      studentMessage: "不知道",
      teacherReply: "提示：从 1 往后数 1 个。",
    };
    const rLength = await judge.grade(sample);
    const rNoTool = await judge.grade(sample);
    const rInvalidArgs = await judge.grade(sample);
    const rQuote = await judge.grade(sample);
    const rTransport = await judge.grade(sample);
    const rHttp = await judge.grade(sample);

    expect(rLength.missing?.kind).toBe("length");
    expect(rNoTool.missing?.kind).toBe("no_tool_call");
    expect(rInvalidArgs.missing?.kind).toBe("invalid_arguments");
    expect(rQuote.missing?.kind).toBe("non_contiguous_quote");
    expect(rTransport.missing?.kind).toBe("transport");
    expect(rTransport.failure?.kind).toBe("transport");
    expect(rHttp.missing?.kind).toBe("http");
    expect(rHttp.failure).toMatchObject({ kind: "http", status: 429 });
  } finally {
    fetchSpy.mockRestore();
    globalThis.fetch = originalFetch;
  }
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
