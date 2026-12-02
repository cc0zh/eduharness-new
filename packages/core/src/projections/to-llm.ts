import type { ContentBlock, NativeMessage } from "../types.js";

interface PendingToolCall {
  readonly originalId: string;
  readonly id: string;
  readonly name: string;
  result?: Extract<NativeMessage, { role: "toolResult" }>;
}

function copyMessage(message: NativeMessage): NativeMessage {
  return cloneValue(message);
}

function cloneValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => cloneValue(item)) as T;
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, cloneValue(child)]),
    ) as T;
  }
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasValidArguments(block: Extract<ContentBlock, { type: "toolCall" }>): boolean {
  return !block.argumentsError && isObject(block.arguments);
}

function canonicalProvider(provider: string): string {
  const head = provider.split(/[/:]/, 1)[0]?.toLowerCase() ?? "";
  if (head === "openai-codex") return "openai";
  if (head === "google" || head === "gemini") return "google";
  return head;
}

function targetProvider(family: string): string {
  return canonicalProvider(family);
}

function sameProvider(left: string, right: string): boolean {
  return canonicalProvider(left) === canonicalProvider(right);
}

function uniqueToolCallId(
  originalId: string,
  used: Set<string>,
  serial: { value: number },
): string {
  const base = originalId || "call";
  let id = base;
  while (!id || used.has(id)) id = `${base}_${++serial.value}`;
  used.add(id);
  return id;
}

function textOnlyUserContent(message: Extract<NativeMessage, { role: "user" }>) {
  return typeof message.content === "string"
    ? [{ type: "text" as const, text: message.content }]
    : message.content;
}

function mergeAdjacentMessages(
  messages: readonly NativeMessage[],
  target?: string,
): NativeMessage[] {
  const merged: NativeMessage[] = [];
  for (const message of messages) {
    const previous = merged.at(-1);
    if (
      previous?.role === "assistant" &&
      message.role === "assistant" &&
      (target !== undefined || sameProvider(previous.provider, message.provider))
    ) {
      merged[merged.length - 1] = {
        ...message,
        content: [...previous.content, ...message.content],
      };
      continue;
    }
    if (previous?.role === "user" && message.role === "user") {
      merged[merged.length - 1] = {
        ...message,
        content: [...textOnlyUserContent(previous), ...textOnlyUserContent(message)],
        thought: [previous.thought, message.thought].filter(Boolean).join("\n") || undefined,
        confidence: message.confidence ?? previous.confidence,
      };
      continue;
    }
    merged.push(message);
  }
  return merged;
}

function filterForTarget(messages: readonly NativeMessage[], family?: string): NativeMessage[] {
  if (!family) return [...messages];
  const target = targetProvider(family);
  const filtered: NativeMessage[] = [];
  for (const message of messages) {
    if (message.role !== "assistant" || sameProvider(message.provider, target)) {
      filtered.push(message);
      continue;
    }
    const content = message.content.flatMap<ContentBlock>((block): ContentBlock[] => {
      if (block.type === "thinking") return [];
      if (block.type === "text") {
        const { textSignature: _signature, ...text } = block;
        return [text];
      }
      if (block.type === "toolCall") {
        const { thoughtSignature: _signature, ...call } = block;
        return [call];
      }
      return [block];
    });
    if (content.length > 0) filtered.push({ ...message, content });
  }
  return filtered;
}

/** Repair a persisted native history before adapting it to a provider wire format. */
export function toLlmMessages(input: readonly NativeMessage[], family?: string): NativeMessage[] {
  const usedIds = new Set<string>();
  const serial = { value: 0 };
  let pending: PendingToolCall[] | undefined;
  const repaired: NativeMessage[] = [];

  const flushToolBatch = (timestamp: number) => {
    if (!pending) return;
    for (const call of pending) {
      repaired.push(
        call.result ?? {
          role: "toolResult",
          timestamp,
          toolCallId: call.id,
          toolName: call.name,
          content: [{ type: "text", text: "[Interrupted by learner before completion]" }],
          isError: true,
        },
      );
    }
    pending = undefined;
  };

  for (const source of input) {
    const message = copyMessage(source);
    if (message.role === "toolResult") {
      const match = pending?.find(
        (call) => call.originalId === message.toolCallId && call.result === undefined,
      );
      if (match) match.result = { ...message, toolCallId: match.id };
      continue;
    }

    if (message.role === "assistant") {
      flushToolBatch(message.timestamp);
      const content: ContentBlock[] = [];
      const calls: PendingToolCall[] = [];
      const pureToolReport =
        message.stopReason === "toolUse" &&
        message.content.some((block) => block.type === "toolCall" && hasValidArguments(block));
      for (const block of message.content) {
        if (block.type === "toolCall") {
          if (!hasValidArguments(block)) continue;
          const id = uniqueToolCallId(block.id, usedIds, serial);
          calls.push({ originalId: block.id, id, name: block.name });
          content.push({ ...block, id });
        } else if (block.type === "text") {
          if (pureToolReport) continue;
          if (block.text.trim()) content.push(block);
        } else if (block.type === "thinking") {
          if (!block.thinking.trim() && !block.thinkingSignature && !block.redacted) continue;
          content.push(block);
        } else content.push(block);
      }
      if (content.length === 0) continue;
      repaired.push({ ...message, content });
      if (calls.length > 0) pending = calls;
      continue;
    }

    flushToolBatch(message.timestamp);
    repaired.push(message);
  }
  flushToolBatch(input.at(-1)?.timestamp ?? 0);

  const targetFiltered = filterForTarget(repaired, family);
  return mergeAdjacentMessages(targetFiltered, family);
}
