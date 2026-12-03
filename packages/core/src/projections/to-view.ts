import { failedToolCalls, getToolVisibility, visibleToolText } from "../tools.js";
import type {
  ContentBlock,
  JsonValue,
  LessonArm,
  LessonPhase,
  NativeMessage,
  PersistedMessage,
  SessionRecord,
} from "../types.js";
import { handoffSuffix } from "./handoff-sample.js";

type PublicMedia =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };
type PublicCall = {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, JsonValue>;
};
type XrayRecord = Pick<PersistedMessage, "sessionId" | "messageId" | "seq"> & {
  message: { timestamp: number } & (
    | { role: "user"; content: string | PublicMedia[] }
    | { role: "assistant"; content: (PublicMedia | PublicCall)[] }
    | { role: "toolResult"; toolCallId: string; toolName: string; content: PublicMedia[] }
  );
};

export interface QuestionProjection {
  readonly pendingQuestion: {
    toolCallId: string;
    toolName: "ask_check" | "pose_problem";
    prompt: string;
  } | null;
  readonly hintLevel: HintLevel;
  readonly canReveal: boolean;
  readonly revealedAt: number | null;
  readonly lockedSeq: number | null;
  readonly retryQueue: readonly { toolCallId: string; revealedAt: number; status: "surrendered" }[];
}

export interface ViewProjection extends QuestionProjection {
  readonly dialogue: readonly { role: "assistant" | "user"; text: string }[];
  readonly xray: readonly XrayRecord[];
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

function publicMedia(block: ContentBlock): PublicMedia[] {
  if (block.type === "text") return [{ type: "text", text: block.text }];
  if (block.type === "image")
    return [{ type: "image", data: block.data, mimeType: block.mimeType }];
  return [];
}

function textFromUser(message: Extract<NativeMessage, { role: "user" }>): string {
  if (typeof message.content === "string") return message.content;
  const parts = message.content.map((block) => (block.type === "text" ? block.text : "[图片]"));
  return parts.join("\n");
}

function learnerSafeRecord(
  record: PersistedMessage,
  failed: ReadonlySet<string>,
): XrayRecord | undefined {
  const { message, sessionId, messageId, seq } = record;
  const envelope = { sessionId, messageId, seq };
  const { role, timestamp } = message;
  if (role === "toolResult") {
    if (message.isError || !getToolVisibility(message.toolName)?.showResult) return undefined;
    return {
      ...envelope,
      message: {
        role,
        timestamp,
        toolCallId: message.toolCallId,
        toolName: message.toolName,
        content: message.content.flatMap(publicMedia),
      },
    };
  }
  if (role === "system") return undefined;
  if (role === "user")
    return {
      ...envelope,
      message: {
        role,
        timestamp,
        content:
          typeof message.content === "string"
            ? message.content
            : message.content.flatMap(publicMedia),
      },
    };
  const content = message.content.flatMap<PublicMedia | PublicCall>((block) => {
    if (block.type === "text" || block.type === "image") return publicMedia(block);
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
        visibleArgs[key] = typeof value === "string" ? value : [...value];
    }
    if (Object.keys(visibleArgs).length === 0) return [];
    return [{ type: "toolCall", id: block.id, name: block.name, arguments: visibleArgs }];
  });
  if (content.length === 0) return undefined;
  return { ...envelope, message: { role, timestamp, content } };
}

export function projectView(
  session: SessionRecord,
  records: readonly PersistedMessage[],
  sampleArm: LessonArm = "S",
  question?: QuestionProjection,
): ViewProjection {
  const unique = uniqueRecords(records, session.sessionId);
  const failed = failedToolCalls(unique);
  const xray = unique.flatMap((record) => {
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
    const suffix = handoffSuffix(sampleArm, message);
    const text = parts.join("\n");
    if (!text && suffix) {
      const previous = dialogue.at(-1);
      if (previous?.role === "assistant" && previous.text) previous.text += suffix;
    }
    if (parts.length > 0) dialogue.push({ role: "assistant", text: text + (text ? suffix : "") });
  }

  const strict: { role: "assistant" | "user"; text: string }[] = [];
  for (const item of dialogue) {
    const previous = strict.at(-1);
    if (previous?.role === item.role) previous.text += `\n${item.text}`;
    else strict.push(item);
  }
  return {
    dialogue: strict,
    xray,
    phase: session.phase,
    pendingQuestion: null,
    hintLevel: 0,
    canReveal: false,
    revealedAt: null,
    lockedSeq: null,
    retryQueue: [],
    ...question,
  };
}

import type { HintLevel } from "../hint-state.js";
