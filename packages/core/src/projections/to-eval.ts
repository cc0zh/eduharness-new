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

function stringArgument(
  message: Extract<NativeMessage, { role: "assistant" }>,
  name: string,
  key: string,
): string | undefined {
  const call = message.content.find((block) => block.type === "toolCall" && block.name === name);
  if (call?.type !== "toolCall" || call.argumentsError) return undefined;
  const value = call.arguments[key];
  return typeof value === "string" ? value : undefined;
}

export function projectEvalTranscript(
  records: readonly PersistedMessage[],
): EvalTranscriptMessage[] {
  const turns: { role: "teacher" | "learner"; text: string }[] = [];
  const append = (role: "teacher" | "learner", text: string) => {
    if (!text) return;
    const last = turns.at(-1);
    if (last?.role === role) last.text += `\n${text}`;
    else turns.push({ role, text });
  };

  for (const { message } of sortedRecords(records)) {
    if (message.role === "assistant") {
      const parts = message.content
        .filter((block) => block.type === "text")
        .map((block) => block.text);
      for (const [name, key] of [
        ["update_board", "text"],
        ["ask_check", "stem"],
        ["pose_problem", "transferContext"],
      ] as const) {
        const value = stringArgument(message, name, key);
        if (value) parts.push(value);
      }
      append("teacher", parts.filter(Boolean).join("\n"));
    } else if (message.role === "user") append("learner", userText(message));
  }

  if (turns.length > 0 && turns[0]?.role !== "learner")
    throw new Error("Evaluation transcript must start with a learner opening message.");
  return turns.map((turn, index) => ({ ...turn, id: String(index + 1) }));
}
