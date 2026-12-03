import { failedToolCalls, visibleToolText } from "../tools.js";
import type { NativeMessage, PersistedMessage } from "../types.js";

export interface EvalTranscriptMessage {
  readonly id: string;
  readonly role: "teacher" | "learner";
  readonly text: string;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortedRecords(records: readonly PersistedMessage[]): PersistedMessage[] {
  return [...records].sort(
    (left, right) => left.seq - right.seq || compareStrings(left.messageId, right.messageId),
  );
}

function userText(message: Extract<NativeMessage, { role: "user" }>): string {
  const text =
    typeof message.content === "string"
      ? message.content
      : message.content.map((block) => (block.type === "text" ? block.text : "[图片]")).join("\n");
  return [
    text ? `[作答] ${text}` : "",
    message.thought ? `[思路] ${message.thought}` : "",
    message.confidence === undefined ? "" : `[置信度] ${message.confidence}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function projectEvalTranscript(
  records: readonly PersistedMessage[],
): EvalTranscriptMessage[] {
  const failed = failedToolCalls(records);
  const turns: { role: "teacher" | "learner"; text: string }[] = [];
  const append = (role: "teacher" | "learner", text: string) => {
    if (!text) return;
    const last = turns.at(-1);
    if (last?.role === role) last.text += `\n${text}`;
    else turns.push({ role, text });
  };

  for (const { message } of sortedRecords(records)) {
    if (message.role === "assistant") {
      const parts: string[] = [];
      for (const block of message.content) {
        if (block.type === "text") parts.push(block.text);
        const value =
          message.stopReason === "aborted" || message.stopReason === "error"
            ? undefined
            : visibleToolText(block, failed);
        if (value) parts.push(value);
      }
      append("teacher", parts.filter(Boolean).join("\n"));
    } else if (message.role === "user") append("learner", userText(message));
  }

  if (turns.length > 0 && turns[0]?.role !== "learner")
    throw new Error("Evaluation transcript must start with a learner opening message.");
  return turns.map((turn, index) => ({ ...turn, id: String(index + 1) }));
}
