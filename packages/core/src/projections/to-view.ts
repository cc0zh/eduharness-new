import { failedToolCalls, getToolVisibility, visibleToolText } from "../tools.js";
import type {
  ContentBlock,
  JsonValue,
  LessonPhase,
  NativeMessage,
  PersistedMessage,
  SessionRecord,
} from "../types.js";

export interface ViewProjection {
  readonly dialogue: readonly { role: "assistant" | "user"; text: string }[];
  readonly xray: readonly PersistedMessage[];
  readonly phase: LessonPhase;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareRecords(left: PersistedMessage, right: PersistedMessage): number {
  return left.seq - right.seq || compareStrings(left.messageId, right.messageId);
}

function uniqueRecords(
  records: readonly PersistedMessage[],
  sessionId: string,
): PersistedMessage[] {
  const sorted = records
    .filter((record) => record.sessionId === sessionId)
    .map((record) => ({ record, stable: JSON.stringify(record) ?? "" }))
    .sort(
      (left, right) =>
        compareRecords(left.record, right.record) || compareStrings(left.stable, right.stable),
    );
  const seen = new Set<string>();
  return sorted.flatMap(({ record }) => {
    const key = `${record.sessionId}\0${record.messageId}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [record];
  });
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

function textFromUser(message: Extract<NativeMessage, { role: "user" }>): string {
  if (typeof message.content === "string") return message.content;
  const parts = message.content.map((block) => (block.type === "text" ? block.text : "[图片]"));
  return parts.join("\n");
}

function learnerSafeRecord(
  record: PersistedMessage,
  failed: ReadonlySet<string>,
): PersistedMessage | undefined {
  const message = record.message;
  if (message.role === "toolResult") {
    if (message.isError || !getToolVisibility(message.toolName)?.showResult) return undefined;
    return {
      ...record,
      message: { ...message, details: undefined, usage: undefined },
    };
  }
  if (message.role !== "assistant") return cloneValue(record);
  const content = message.content.flatMap<ContentBlock>((block): ContentBlock[] => {
    if (block.type === "text" || block.type === "image") return [block];
    if (
      block.type !== "toolCall" ||
      block.argumentsError ||
      failed.has(block.id) ||
      message.stopReason === "aborted" ||
      message.stopReason === "error"
    )
      return [];
    const visibility = getToolVisibility(block.name);
    if (!visibility) return [];
    const visibleArgs: Record<string, JsonValue> = {};
    const text = visibleToolText(block);
    if (visibility.textField && text !== undefined) visibleArgs[visibility.textField] = text;
    for (const key of visibility.xrayFields ?? []) {
      const value = block.arguments[key];
      if (
        typeof value === "string" ||
        (Array.isArray(value) && value.every((item) => typeof item === "string"))
      )
        visibleArgs[key] = value;
    }
    if (Object.keys(visibleArgs).length === 0) return [];
    return [{ ...block, arguments: visibleArgs }];
  });
  if (content.length === 0) return undefined;
  return { ...record, message: { ...message, content } };
}

export function projectView(
  session: SessionRecord,
  records: readonly PersistedMessage[],
): ViewProjection {
  const unique = uniqueRecords(records, session.sessionId);
  const failed = failedToolCalls(unique);
  const revealed = session.status === "completed";
  const xray = revealed
    ? unique.map((record) => cloneValue(record))
    : unique.flatMap((record) => {
        const safe = learnerSafeRecord(record, failed);
        return safe ? [safe] : [];
      });
  const dialogue: { role: "assistant" | "user"; text: string }[] = [];

  for (const { message } of unique) {
    if (message.role === "user") {
      dialogue.push({ role: "user", text: textFromUser(message) });
      continue;
    }
    if (message.role !== "assistant") continue;
    const parts: string[] = [];
    for (const block of message.content) {
      if (block.type === "text") parts.push(block.text);
      const text =
        message.stopReason === "aborted" || message.stopReason === "error"
          ? undefined
          : visibleToolText(block, failed);
      if (text) parts.push(text);
    }
    if (parts.length > 0) dialogue.push({ role: "assistant", text: parts.join("\n") });
  }

  const strict: { role: "assistant" | "user"; text: string }[] = [];
  for (const item of dialogue) {
    const previous = strict.at(-1);
    if (previous?.role === item.role) previous.text += `\n${item.text}`;
    else strict.push(item);
  }
  return { dialogue: strict, xray, phase: session.phase };
}
