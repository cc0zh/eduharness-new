import type { ContentBlock, NativeMessage } from "../types.js";

interface PendingToolCall {
  readonly id: string;
  readonly name: string;
}

function validArguments(block: Extract<ContentBlock, { type: "toolCall" }>): boolean {
  return (
    !block.argumentsError &&
    block.arguments !== null &&
    typeof block.arguments === "object" &&
    !Array.isArray(block.arguments)
  );
}

/** Keep the persisted call/result history self-consistent before handing it to pi. */
export function toLlmMessages(input: readonly NativeMessage[]): NativeMessage[] {
  const output: NativeMessage[] = [];
  const pending = new Map<string, PendingToolCall>();
  const abandonedCallIds = new Set<string>();

  const closePending = (timestamp: number) => {
    for (const call of pending.values()) {
      output.push({
        role: "toolResult",
        timestamp,
        toolCallId: call.id,
        toolName: call.name,
        content: [{ type: "text", text: "[Interrupted by learner before completion]" }],
        isError: true,
      });
    }
    pending.clear();
  };

  for (const message of input) {
    if (message.role === "toolResult") {
      if (abandonedCallIds.has(message.toolCallId)) continue;
      if (!pending.delete(message.toolCallId)) continue;
      output.push(message);
      continue;
    }

    if (message.role !== "assistant") {
      closePending(message.timestamp);
      output.push(message);
      continue;
    }

    closePending(message.timestamp);
    const content = message.content.filter(
      (block) => block.type !== "toolCall" || validArguments(block),
    );
    const calls = content.filter(
      (block): block is Extract<ContentBlock, { type: "toolCall" }> => block.type === "toolCall",
    );
    if (content.length === 0) continue;
    output.push(content === message.content ? message : { ...message, content });

    if (message.stopReason === "aborted" || message.stopReason === "error") {
      // pi drops these incomplete assistant turns, so their results must not be replayed alone.
      for (const call of calls) abandonedCallIds.add(call.id);
      continue;
    }
    for (const call of calls) pending.set(call.id, { id: call.id, name: call.name });
  }

  closePending(input.at(-1)?.timestamp ?? 0);
  return output;
}
