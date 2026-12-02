import { describe, expect, it } from "vitest";
import { toLlmMessages } from "../index.js";
import type { NativeMessage } from "../types.js";

const assistant = (
  content: Extract<NativeMessage, { role: "assistant" }>["content"],
  provider = "openai",
  model = "model-a",
  stopReason: "stop" | "toolUse" | "aborted" | "error" = "toolUse",
  timestamp = 1,
): NativeMessage => ({
  role: "assistant",
  timestamp,
  content,
  api: "openai-completions",
  provider,
  model,
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason,
});

const result = (toolCallId: string, timestamp: number): NativeMessage => ({
  role: "toolResult",
  timestamp,
  toolCallId,
  toolName: "ask_check",
  content: [{ type: "text", text: `result-${toolCallId}` }],
  isError: false,
});

describe("toLlmMessages repair", () => {
  it("pairs every call regardless of stopReason and groups completed and interrupted parallel results", () => {
    const callTurn = assistant([
      { type: "toolCall", id: "complete", name: "ask_check", arguments: { stem: "one" } },
      {
        type: "toolCall",
        id: "pending",
        name: "pose_problem",
        arguments: { transferContext: "two" },
      },
    ]);
    const user: NativeMessage = { role: "user", timestamp: 2, content: "answer" };
    const output = toLlmMessages([callTurn, result("complete", 1), user]);
    const calls = output.flatMap((message) =>
      message.role === "assistant"
        ? message.content.filter((block) => block.type === "toolCall").map((block) => block.id)
        : [],
    );
    const results = output.filter((message) => message.role === "toolResult");
    expect(calls).toEqual(["complete", "pending"]);
    expect(results.map((message) => message.toolCallId)).toEqual(calls);
    expect(results[0]).toMatchObject({ isError: false, content: [{ text: "result-complete" }] });
    expect(results[1]).toMatchObject({
      isError: true,
      content: [{ text: "[Interrupted by learner before completion]" }],
    });
    expect(output.map((message) => message.role)).toEqual([
      "assistant",
      "toolResult",
      "toolResult",
      "user",
    ]);
    expect(toLlmMessages([])).toEqual([]);
    const only: NativeMessage = { role: "user", timestamp: 1, content: "only" };
    expect(toLlmMessages([only])).toEqual([only]);
    const normalStop = toLlmMessages([
      assistant(
        [{ type: "toolCall", id: "stop-call", name: "ask_check", arguments: {} }],
        "openai",
        "model-a",
        "stop",
      ),
    ]);
    expect(
      normalStop.find(
        (message) => message.role === "toolResult" && message.toolCallId === "stop-call",
      ),
    ).toMatchObject({
      isError: true,
      content: [{ text: "[Interrupted by learner before completion]" }],
    });
  });

  it("drops malformed calls and empty assistant messages after cleaning", () => {
    const malformed = {
      ...assistant(
        [
          { type: "text", text: "" },
          {
            type: "toolCall",
            id: "unfinished",
            name: "ask_check",
            arguments: {},
            argumentsError: "unterminated JSON",
          },
        ],
        "openai",
        "model-a",
        "error",
      ),
    };
    const arrayArguments = assistant(
      [
        {
          type: "toolCall",
          id: "array-args",
          name: "ask_check",
          arguments: [] as unknown as Record<string, never>,
        },
      ],
      "openai",
      "model-a",
      "toolUse",
      2,
    );
    const output = toLlmMessages([malformed, arrayArguments]);
    expect(output).toEqual([]);
    expect(
      toLlmMessages([
        assistant([{ type: "thinking", thinking: "" }], "openai", "model-a", "error"),
      ]),
    ).toEqual([]);
    const partialText = toLlmMessages([
      assistant(
        [
          { type: "text", text: "Keep generated text" },
          {
            type: "toolCall",
            id: "bad-json",
            name: "ask_check",
            arguments: {},
            argumentsError: "partial",
          },
        ],
        "openai",
        "model-a",
        "error",
      ),
    ]);
    expect(partialText).toMatchObject([
      { role: "assistant", content: [{ type: "text", text: "Keep generated text" }] },
    ]);
    const textBesideInterruptedCall = toLlmMessages([
      assistant(
        [
          { type: "text", text: "Keep this explanation" },
          { type: "toolCall", id: "incomplete", name: "ask_check", arguments: { stem: "Why?" } },
        ],
        "openai",
        "model-a",
        "aborted",
      ),
    ]);
    expect(textBesideInterruptedCall[0]).toMatchObject({
      role: "assistant",
      content: [{ type: "text", text: "Keep this explanation" }, { type: "toolCall" }],
    });
  });

  it("strips foreign thinking before merging adjacent same-family assistant turns", () => {
    const fromOpenAI = assistant(
      [
        { type: "thinking", thinking: "private reasoning", thinkingSignature: "openai-signature" },
        { type: "text", text: "first" },
      ],
      "openai",
      "model-a",
    );
    const fromAnthropic = assistant(
      [
        { type: "thinking", thinking: "current reasoning", thinkingSignature: "anthropic-sig" },
        { type: "text", text: "second" },
      ],
      "anthropic",
      "model-b",
      "stop",
      2,
    );
    const output = toLlmMessages([fromOpenAI, fromAnthropic], "anthropic/model-c");
    expect(output).toHaveLength(1);
    expect(output[0]).toMatchObject({
      role: "assistant",
      content: [
        { type: "text", text: "first" },
        { type: "thinking", thinking: "current reasoning", thinkingSignature: "anthropic-sig" },
        { type: "text", text: "second" },
      ],
    });
    const sameFamily = toLlmMessages(
      [
        assistant([{ type: "text", text: "one" }], "openai", "model-a"),
        assistant([{ type: "text", text: "two" }], "openai", "model-b", "stop", 2),
      ],
      "openai-codex/model-c",
    );
    expect(sameFamily).toHaveLength(1);
    const familyByProvider = toLlmMessages([
      assistant([{ type: "text", text: "openai" }], "openai", "gpt-a"),
      assistant([{ type: "text", text: "codex" }], "openai-codex", "codex-b", "stop", 2),
    ]);
    expect(familyByProvider).toHaveLength(1);
    expect(
      toLlmMessages([
        assistant([{ type: "text", text: "first model" }], "openai", "gpt-a"),
        assistant([{ type: "text", text: "second model" }], "openai", "gpt-b", "stop", 2),
      ]),
    ).toHaveLength(1);
    const signatures = toLlmMessages([
      assistant(
        [
          { type: "thinking", thinking: "reasoning", thinkingSignature: "kept" },
          {
            type: "toolCall",
            id: "sig",
            name: "ask_check",
            arguments: {},
            thoughtSignature: "kept-call",
          },
        ],
        "openai",
        "model-a",
      ),
    ]);
    expect(signatures[0]).toMatchObject({
      content: [{ thinkingSignature: "kept" }, { thoughtSignature: "kept-call" }],
    });
  });

  it("keeps pure tool turns free of text and leaves each batch's result messages contiguous", () => {
    const output = toLlmMessages([
      assistant(
        [
          { type: "text", text: "tool-only narration" },
          { type: "toolCall", id: "a", name: "ask_check", arguments: {} },
          { type: "toolCall", id: "b", name: "pose_problem", arguments: {} },
        ],
        "openai",
        "model-a",
        "toolUse",
      ),
      result("a", 1),
      result("b", 1),
    ]);
    expect(output[0]?.role).toBe("assistant");
    if (output[0]?.role === "assistant") {
      expect(output[0].content.filter((block) => block.type === "text")).toEqual([]);
    }
    expect(output.slice(1).map((message) => message.role)).toEqual(["toolResult", "toolResult"]);
    expect(
      output.slice(1).map((message) => message.role === "toolResult" && message.toolCallId),
    ).toEqual(["a", "b"]);
  });

  it("merges adjacent assistant and user messages without changing user metadata", () => {
    const firstUser: NativeMessage = { role: "user", timestamp: 1, content: "one", thought: "t1" };
    const secondUser: NativeMessage = {
      role: "user",
      timestamp: 2,
      content: "two",
      thought: "t2",
      confidence: 0.7,
    };
    const output = toLlmMessages([
      assistant([{ type: "text", text: "first" }]),
      assistant([{ type: "text", text: "second" }], "openai", "model-b", "stop", 2),
      firstUser,
      secondUser,
    ]);
    expect(output).toHaveLength(2);
    expect(output[0]).toMatchObject({
      role: "assistant",
      content: [{ text: "first" }, { text: "second" }],
    });
    expect(output[1]).toMatchObject({
      role: "user",
      content: [
        { type: "text", text: "one" },
        { type: "text", text: "two" },
      ],
      thought: "t1\nt2",
      confidence: 0.7,
    });
  });

  it("globally uniquifies repeated call ids, synchronizes results, and prunes orphan results", () => {
    const first = assistant([
      { type: "toolCall", id: "dup", name: "ask_check", arguments: { stem: "first" } },
    ]);
    const second = assistant(
      [{ type: "toolCall", id: "dup", name: "ask_check", arguments: { stem: "second" } }],
      "openai",
      "model-a",
      "toolUse",
      2,
    );
    const firstResult = result("dup", 1);
    const secondResult = result("dup", 2);
    const orphan: NativeMessage = {
      role: "toolResult",
      timestamp: 3,
      toolCallId: "orphan",
      toolName: "bad",
      content: [],
      isError: false,
    };
    const output = toLlmMessages([first, firstResult, second, secondResult, orphan]);
    const callIds = output.flatMap((message) =>
      message.role === "assistant"
        ? message.content.filter((block) => block.type === "toolCall").map((block) => block.id)
        : [],
    );
    expect(callIds).toHaveLength(2);
    expect(new Set(callIds).size).toBe(2);
    expect(
      output
        .filter((message) => message.role === "toolResult")
        .map((message) => message.toolCallId),
    ).toEqual(callIds);
    expect(
      output.some((message) => message.role === "toolResult" && message.toolCallId === "orphan"),
    ).toBe(false);
  });
});
