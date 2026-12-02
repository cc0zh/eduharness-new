import { createRequire } from "node:module";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { ARM_C_SUFFIX, TEACHER_CONSTITUTION_V0 } from "./constitution.js";

export interface TeacherConfig {
  arm: "S" | "B" | "C";
  systemPrefix: string;
  dynamicTail(state: unknown): string;
  tools: AgentTool[];
  maskEnabled: boolean;
  suspensionEnabled: boolean;
  committedKeyEnabled: boolean;
}

type ToolDefinition = Pick<
  AgentTool,
  "name" | "label" | "description" | "executionMode" | "parameters"
>;

// Core currently emits declarations only, and CI typechecks before any build. Load its
// canonical schemas through Node's TS stripping until core has a runtime package entry.
const { staticTools }: { staticTools: readonly ToolDefinition[] } = createRequire(import.meta.url)(
  "@eduharness/core/src/tools.ts",
);

function withoutSuspension(tool: ToolDefinition): ToolDefinition {
  if (tool.name !== "ask_check" && tool.name !== "pose_problem") return tool;

  const schema = tool.parameters as {
    properties: Readonly<Record<string, object>>;
    required: readonly string[];
  };
  const { committedKey: _, ...properties } = schema.properties;
  return {
    ...tool,
    description: tool.name === "pose_problem" ? "Pose a transfer problem." : tool.description,
    parameters: Object.freeze({
      ...schema,
      properties: Object.freeze(properties),
      required: Object.freeze(schema.required.filter((field) => field !== "committedKey")),
    }),
  };
}

function freezeTools(definitions: readonly ToolDefinition[]): AgentTool[] {
  const tools = definitions.map((definition) =>
    Object.freeze<AgentTool>({
      ...definition,
      // PR4 binds execution using the run state and arm flags; do not report fake tool success.
      async execute() {
        throw new Error(`Teacher tool '${definition.name}' has no bound runtime handler.`);
      },
    }),
  );
  Object.freeze(tools);
  return tools;
}

const fullTools = freezeTools(staticTools);
// Keep the question tools in B/C so the same teaching actions remain available. PR4 must
// bind them as ordinary, non-terminating calls with no committed-key write in these arms.
const ablatedTools = freezeTools(staticTools.map(withoutSuspension));

const phases = ["probe", "plan", "teach", "practice"];

function isTurnCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Read the phase and passed node IDs from lesson state; PR4 supplies the turn counters.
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

export function buildTeacherConfig(arm: TeacherConfig["arm"]): TeacherConfig {
  const full = arm === "S";
  return {
    arm,
    systemPrefix: arm === "C" ? TEACHER_CONSTITUTION_V0 + ARM_C_SUFFIX : TEACHER_CONSTITUTION_V0,
    dynamicTail,
    tools: full ? fullTools : ablatedTools,
    maskEnabled: full,
    suspensionEnabled: full,
    committedKeyEnabled: full,
  };
}
