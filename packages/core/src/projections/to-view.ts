import type { LessonPhase, NativeMessage, PersistedMessage, SessionRecord } from "../types.js";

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

function omitCommittedKey(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(omitCommittedKey);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== "committedKey")
        .map(([key, child]) => [key, omitCommittedKey(child)]),
    );
  }
  return value;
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

function argumentText(
  message: Extract<NativeMessage, { role: "assistant" }>,
  name: string,
  key: string,
): string | undefined {
  const call = message.content.find((block) => block.type === "toolCall" && block.name === name);
  if (call?.type !== "toolCall" || call.argumentsError) return undefined;
  const value = call.arguments[key];
  return typeof value === "string" ? value : undefined;
}

export function projectView(
  session: SessionRecord,
  records: readonly PersistedMessage[],
): ViewProjection {
  const unique = uniqueRecords(records, session.sessionId);
  const revealed = session.status === "completed";
  const xray = revealed
    ? unique.map((record) => cloneValue(record))
    : unique.map((record) => omitCommittedKey(record) as PersistedMessage);
  const dialogue: { role: "assistant" | "user"; text: string }[] = [];

  for (const { message } of unique) {
    if (message.role === "user") {
      dialogue.push({ role: "user", text: textFromUser(message) });
      continue;
    }
    if (message.role !== "assistant") continue;
    const parts = message.content
      .filter((block) => block.type === "text")
      .map((block) => block.text);
    for (const nameAndKey of [
      ["update_board", "text"],
      ["ask_check", "stem"],
      ["pose_problem", "transferContext"],
    ] as const) {
      const value = argumentText(message, nameAndKey[0], nameAndKey[1]);
      if (value) parts.push(value);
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
