import type { LessonState } from "../../../../packages/core/src/check-state.js";
import { staticTools } from "../../../../packages/core/src/tools.js";
import type { TeacherConfig, ToolDefinition } from "../agent-runtime.js";
import { TEACHER_CONSTITUTION } from "./constitution.js";

export type { TeacherConfig } from "../agent-runtime.js";

function withoutSuspension(tool: ToolDefinition): ToolDefinition {
  if (tool.name !== "ask_check" && tool.name !== "pose_problem") return tool;

  const schema = tool.parameters as {
    properties: Readonly<Record<string, object>>;
    required: readonly string[];
  };
  const { executionMode: _executionMode, ...definition } = tool;
  const { committedKey: _, ...properties } = schema.properties;
  return {
    ...definition,
    description: tool.name === "pose_problem" ? "Pose a transfer problem." : tool.description,
    parameters: Object.freeze({
      ...schema,
      properties: Object.freeze(properties),
      required: Object.freeze(schema.required.filter((field) => field !== "committedKey")),
    }),
  };
}

const ablatedTools = Object.freeze(
  staticTools.map((tool) => Object.freeze(withoutSuspension(tool))),
);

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
  const rule = (state as LessonState).ruleAttempts?.at(-1);
  if (rule) {
    lines.push(`ask_rule 状态: ${rule.status}（节点 ${rule.nodeId}）`);
    if (rule.status === "parrot" || rule.status === "too_short") {
      lines.push("上次自述被拦：先用不同的具体情境把任务变小，再请学生自己归纳。");
    }
  }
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

export function buildTeacherConfig(arm: TeacherConfig["arm"]): TeacherConfig {
  const full = arm === "S";
  return {
    arm,
    systemPrefix: TEACHER_CONSTITUTION,
    dynamicTail,
    tools: full ? staticTools : ablatedTools,
    maskEnabled: full,
    suspensionEnabled: full,
    committedKeyEnabled: full,
  };
}
