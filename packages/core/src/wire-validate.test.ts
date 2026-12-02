import { describe, expect, it } from "vitest";
import { toLlmMessages, validateWireMessages } from "./index.js";
import type { NativeMessage } from "./types.js";

const assistant = (
  content: Extract<NativeMessage, { role: "assistant" }>["content"],
): NativeMessage => ({
  role: "assistant",
  timestamp: 1,
  content,
  api: "openai-completions",
  provider: "openai",
  model: "test",
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: "toolUse",
});

const interruptionHistory = (): NativeMessage[] => [
  assistant([{ type: "toolCall", id: "call-1", name: "ask_check", arguments: { stem: "Why?" } }]),
  { role: "user", timestamp: 2, content: "I think it is because the sides match." },
];

function anthropicWire(messages: readonly NativeMessage[]): Record<string, unknown>[] {
  const wire: Record<string, unknown>[] = [];
  for (const message of messages) {
    if (message.role === "assistant") {
      wire.push({
        role: "assistant",
        content: message.content.flatMap<Record<string, unknown>>(
          (block): Record<string, unknown>[] =>
            block.type === "toolCall"
              ? [{ type: "tool_use", id: block.id, name: block.name, input: block.arguments }]
              : block.type === "text"
                ? [{ type: "text", text: block.text }]
                : [],
        ),
      });
    } else if (message.role === "toolResult") {
      const part = {
        type: "tool_result",
        tool_use_id: message.toolCallId,
        content: message.content
          .filter((block) => block.type === "text")
          .map((block) => block.text)
          .join("\n"),
        is_error: message.isError,
      };
      const last = wire.at(-1);
      if (last?.role === "user") (last.content as unknown[]).push(part);
      else wire.push({ role: "user", content: [part] });
    } else if (message.role === "user") {
      const content =
        typeof message.content === "string"
          ? message.content
          : message.content
              .filter((b) => b.type === "text")
              .map((b) => b.text)
              .join("\n");
      const last = wire.at(-1);
      if (last?.role === "user") (last.content as unknown[]).push({ type: "text", text: content });
      else wire.push({ role: "user", content: [{ type: "text", text: content }] });
    }
  }
  return wire;
}

function openAiWire(
  messages: readonly NativeMessage[],
  deepseek = false,
): Record<string, unknown>[] {
  return messages.flatMap<Record<string, unknown>>((message): Record<string, unknown>[] => {
    if (message.role === "assistant") {
      const calls = message.content.filter((block) => block.type === "toolCall");
      const text = message.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("\n");
      return [
        {
          role: "assistant",
          ...(text && { content: text }),
          ...(calls.length > 0 && {
            tool_calls: calls.map((call) => ({
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: JSON.stringify(call.arguments) },
            })),
          }),
          ...(deepseek && { reasoning_content: "" }),
        },
      ];
    }
    if (message.role === "toolResult")
      return [
        {
          role: "tool",
          tool_call_id: message.toolCallId,
          content: message.content
            .map((block) => (block.type === "text" ? block.text : ""))
            .join("\n"),
        },
      ];
    if (message.role === "user")
      return [
        {
          role: "user",
          content:
            typeof message.content === "string"
              ? message.content
              : message.content
                  .map((block) => (block.type === "text" ? block.text : ""))
                  .join("\n"),
        },
      ];
    return [];
  });
}

function googleWire(messages: readonly NativeMessage[]): Record<string, unknown>[] {
  const wire: Record<string, unknown>[] = [];
  for (const message of messages) {
    if (message.role === "assistant") {
      const parts = message.content.flatMap<Record<string, unknown>>(
        (block): Record<string, unknown>[] =>
          block.type === "toolCall"
            ? [{ functionCall: { name: block.name, args: block.arguments, id: block.id } }]
            : block.type === "text"
              ? [{ text: block.text }]
              : [],
      );
      if (parts.length) wire.push({ role: "model", parts });
    } else if (message.role === "toolResult") {
      const part = {
        functionResponse: {
          name: message.toolName,
          id: message.toolCallId,
          response: message.isError ? { error: message.content } : { output: message.content },
        },
      };
      const last = wire.at(-1);
      if (
        last?.role === "user" &&
        Array.isArray(last.parts) &&
        (last.parts as unknown[]).some((p) => "functionResponse" in (p as object))
      )
        (last.parts as unknown[]).push(part);
      else wire.push({ role: "user", parts: [part] });
    } else if (message.role === "user") {
      const content =
        typeof message.content === "string"
          ? message.content
          : message.content
              .filter((b) => b.type === "text")
              .map((b) => b.text)
              .join("\n");
      const last = wire.at(-1);
      if (last?.role === "user" && Array.isArray(last.parts))
        (last.parts as unknown[]).push({ text: content });
      else wire.push({ role: "user", parts: [{ text: content }] });
    }
  }
  return wire;
}

describe("provider wire validation", () => {
  it("requires immediate one-to-one Anthropic and OpenAI result batches", () => {
    const anthropicCall = {
      role: "assistant",
      content: [{ type: "tool_use", id: "a", name: "ask_check", input: {} }],
    };
    const anthropicResult = {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "a", content: "ok" }],
    };
    expect(validateWireMessages([anthropicCall, anthropicResult], "anthropic")).toEqual([]);
    expect(
      validateWireMessages(
        [anthropicCall, { role: "user", content: "intervening" }, anthropicResult],
        "anthropic",
      ).length,
    ).toBeGreaterThan(0);
    expect(
      validateWireMessages(
        [
          anthropicCall,
          {
            role: "user",
            content: [{ ...anthropicResult.content[0] }, { ...anthropicResult.content[0] }],
          },
        ],
        "anthropic",
      ).length,
    ).toBeGreaterThan(0);
    expect(
      validateWireMessages([anthropicCall, { role: "user", content: [] }], "anthropic").length,
    ).toBeGreaterThan(0);
    expect(
      validateWireMessages(
        [
          {
            role: "assistant",
            content: [
              { type: "tool_use", id: "dup", name: "ask_check", input: {} },
              { type: "tool_use", id: "dup", name: "pose_problem", input: {} },
            ],
          },
          {
            role: "user",
            content: [
              { type: "tool_result", tool_use_id: "dup", content: "one" },
              { type: "tool_result", tool_use_id: "dup", content: "two" },
            ],
          },
        ],
        "anthropic",
      ).length,
    ).toBeGreaterThan(0);
    expect(
      validateWireMessages([{ role: "user", content: [anthropicResult.content[0]] }], "anthropic")
        .length,
    ).toBeGreaterThan(0);

    const openAiCall = {
      role: "assistant",
      tool_calls: [{ id: "o", type: "function", function: { name: "ask_check", arguments: "{}" } }],
    };
    const openAiResult = { role: "tool", tool_call_id: "o", content: "ok" };
    expect(validateWireMessages([openAiCall, openAiResult], "openai")).toEqual([]);
    expect(
      validateWireMessages(
        [openAiCall, { role: "user", content: "intervening" }, openAiResult],
        "openai",
      ).length,
    ).toBeGreaterThan(0);
    expect(
      validateWireMessages([openAiCall, { ...openAiResult, tool_call_id: "orphan" }], "openai")
        .length,
    ).toBeGreaterThan(0);
    expect(
      validateWireMessages([openAiCall, openAiResult, { ...openAiResult }], "openai").length,
    ).toBeGreaterThan(0);
    expect(
      validateWireMessages(
        [
          { role: "assistant", tool_calls: [{ id: "dup" }, { id: "dup" }] },
          { role: "tool", tool_call_id: "dup", content: "one" },
          { role: "tool", tool_call_id: "dup", content: "two" },
        ],
        "openai",
      ).length,
    ).toBeGreaterThan(0);
  });

  it("validates DeepSeek reasoning and contiguous call batches, and real Gemini parts", () => {
    expect(
      validateWireMessages([{ role: "assistant", tool_calls: [{ id: "d" }] }], "deepseek").join(
        " ",
      ),
    ).toMatch(/reasoning_content.*tool response/s);
    const splitCalls = [
      { role: "assistant", reasoning_content: "", tool_calls: [{ id: "d1" }] },
      { role: "tool", tool_call_id: "d1", content: "ok" },
      { role: "assistant", reasoning_content: "", tool_calls: [{ id: "d2" }] },
      { role: "tool", tool_call_id: "d2", content: "ok" },
    ];
    expect(validateWireMessages(splitCalls, "deepseek").join(" ")).toContain(
      "unaggregated DeepSeek multi-call",
    );

    const googleCall = {
      role: "model",
      parts: [{ functionCall: { id: "g", name: "ask_check", args: {} } }],
    };
    const googleResult = {
      role: "user",
      parts: [{ functionResponse: { id: "g", name: "ask_check", response: { output: "ok" } } }],
    };
    expect(validateWireMessages([googleCall, googleResult], "google")).toEqual([]);
    expect(
      validateWireMessages(
        [googleCall, { role: "user", parts: [{ text: "intervening" }] }, googleResult],
        "google",
      ).length,
    ).toBeGreaterThan(0);
    expect(
      validateWireMessages(
        [
          googleCall,
          {
            role: "user",
            parts: [{ functionResponse: { id: "g", name: "different", response: {} } }],
          },
        ],
        "google",
      ).length,
    ).toBeGreaterThan(0);
    expect(
      validateWireMessages(
        [
          {
            role: "model",
            parts: [
              { functionCall: { id: "g1", name: "a", args: {} } },
              { functionCall: { id: "g2", name: "b", args: {} } },
            ],
          },
          { role: "user", parts: [{ functionResponse: { id: "g1", name: "a", response: {} } }] },
        ],
        "gemini",
      ).length,
    ).toBeGreaterThan(0);
  });

  it("rejects unsupported families instead of silently validating nothing", () => {
    for (const family of ["mistral", "openrouter", "future-provider"]) {
      expect(() => validateWireMessages([], family)).toThrow(/Unsupported wire family/);
    }
  });

  it("validates repaired histories after conversion to the actual provider wire shapes", () => {
    const repaired = toLlmMessages(interruptionHistory());
    expect(validateWireMessages(anthropicWire(repaired), "anthropic")).toEqual([]);
    expect(validateWireMessages(openAiWire(repaired), "openai")).toEqual([]);
    expect(validateWireMessages(openAiWire(repaired, true), "deepseek")).toEqual([]);
    expect(validateWireMessages(googleWire(repaired), "google")).toEqual([]);
  });
});
