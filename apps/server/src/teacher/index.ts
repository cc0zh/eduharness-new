import { staticTools } from "../../../../packages/core/src/tools.js";
import type { TeacherConfig } from "../agent-runtime.js";
import { TEACHER_CONSTITUTION_V0 } from "./constitution.js";

export type { TeacherConfig } from "../agent-runtime.js";

const phases = ["probe", "plan", "teach", "practice"];

function isTurnCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Read the phase and passed node IDs from lesson state.
 * `turnsInNode` is optional until a teach node is active and resets when the active node changes.
 */
function dynamicTail(state: unknown): string {
  if (state === null || typeof state !== "object") {
    throw new TypeError("Expected teacher state with phase, turnsInPhase and completedChecks.");
  }
  const { phase, turnsInPhase, completedChecks, turnsInNode } = state as Record<string, unknown>;
  if (
    typeof phase !== "string" ||
    !phases.includes(phase) ||
    !isTurnCount(turnsInPhase) ||
    !Array.isArray(completedChecks) ||
    !completedChecks.every((id) => typeof id === "string") ||
    (turnsInNode !== undefined && !isTurnCount(turnsInNode))
  ) {
    throw new TypeError("Invalid teacher phase, turn counts or completedChecks.");
  }

  const lines = [
    `phase: ${phase}`,
    `turnsInPhase: ${turnsInPhase}`,
    `已通过节点: ${JSON.stringify(completedChecks)}`,
  ];
  if (phase === "probe" && turnsInPhase >= 3) {
    lines.push("[PHASE_BUDGET_ALERT] probe 已到软上限；收拢已有诊断证据，准备进入 plan。");
  }
  if (phase === "teach" && turnsInNode !== undefined && turnsInNode >= 5) {
    lines.push(
      "[PHASE_BUDGET_ALERT] 当前 teach 节点已到软上限；聚焦剩下的卡点，换成一个更小的尝试。",
    );
  }
  return `\n\n${lines.join("\n")}`;
}

export function buildTeacherConfig(): TeacherConfig {
  return {
    systemPrefix: TEACHER_CONSTITUTION_V0,
    dynamicTail,
    tools: staticTools,
  };
}
