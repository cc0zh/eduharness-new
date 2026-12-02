import type { LessonArm, NativeMessage } from "../types.js";

// v1.1: use the provider's turn boundary, not the wording of the teacher's message.
// B/C tools do not suspend; a toolUse message is not a learner handoff.
export function handoffSuffix(
  arm: LessonArm,
  message: Extract<NativeMessage, { role: "assistant" }>,
): string {
  return arm === "C" && message.stopReason === "stop" ? "\n这是你的推理，下一步由你来判断。" : "";
}
