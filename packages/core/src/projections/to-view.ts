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

function visibleToolText(
  name: string,
  args: Readonly<Record<string, JsonValue>>,
): string | undefined {
  const key =
    name === "update_board"
      ? "text"
      : name === "ask_check"
        ? "stem"
        : name === "pose_problem"
          ? "transferContext"
          : undefined;
  if (!key) return undefined;
  const value = args[key];
  return typeof value === "string" ? value : undefined;
}

function learnerSafeRecord(record: PersistedMessage): PersistedMessage | undefined {
  const message = record.message;
  if (message.role === "toolResult") {
    if (message.toolName !== "update_board") return undefined;
    return {
      ...record,
      message: { ...message, details: undefined, usage: undefined },
    };
  }
  if (message.role !== "assistant") return cloneValue(record);
  const content = message.content.flatMap<ContentBlock>((block): ContentBlock[] => {
    if (block.type !== "toolCall") return [block];
    if (block.argumentsError) return [];
    const visibleArgs: Record<string, JsonValue> = {};
    if (block.name === "update_board" && typeof block.arguments.text === "string")
      visibleArgs.text = block.arguments.text;
    if (block.name === "ask_check") {
      for (const key of ["nodeId", "questionType", "stem", "misconceptionTargets"] as const) {
        const value = block.arguments[key];
        if (value !== undefined) visibleArgs[key] = value;
      }
    }
    if (block.name === "pose_problem" && typeof block.arguments.transferContext === "string")
      visibleArgs.transferContext = block.arguments.transferContext;
    if (block.name === "calc_verify" && typeof block.arguments.expression === "string")
      visibleArgs.expression = block.arguments.expression;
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
  const revealed = session.status === "completed";
  const xray = revealed
    ? unique.map((record) => cloneValue(record))
    : unique.flatMap((record) => {
        const safe = learnerSafeRecord(record);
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
      if (block.type === "toolCall" && !block.argumentsError) {
        const value = visibleToolText(block.name, block.arguments);
        if (value) parts.push(value);
      }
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
