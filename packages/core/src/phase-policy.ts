import type { LessonState, PlanGraph } from "./check-state.js";
import { toolNames } from "./tools.js";
import type { LessonPhase } from "./types.js";

export interface BatchCall {
  readonly toolCallId: string;
  readonly name: string;
}

export interface BatchContext {
  readonly calls: readonly BatchCall[];
  readonly currentCallId: string;
  readonly suspendedCallId?: string;
}

export type ToolDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly message: string };

export function validatePlan(plan: PlanGraph): string[] {
  const issues: string[] = [];
  const ids = new Set<string>();
  if (plan.nodes.length === 0) issues.push("Plan must contain at least one node.");
  if (!plan.nodes.some((node) => node.core))
    issues.push("Plan must contain at least one core node.");
  for (const node of plan.nodes) {
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(node.nodeId))
      issues.push(`Invalid nodeId '${node.nodeId}'. Use letters, digits, '_' or '-'.`);
    if (ids.has(node.nodeId)) issues.push(`Duplicate nodeId '${node.nodeId}'.`);
    ids.add(node.nodeId);
  }

  const edges = new Set<string>();
  const outgoing = new Map<string, string[]>();
  const indegree = new Map([...ids].map((id) => [id, 0]));
  for (const edge of plan.edges) {
    const key = `${edge.from}\0${edge.to}`;
    if (edges.has(key)) issues.push(`Duplicate edge '${edge.from}' -> '${edge.to}'.`);
    edges.add(key);
    if (!ids.has(edge.from) || !ids.has(edge.to)) {
      issues.push(`Edge '${edge.from}' -> '${edge.to}' references an unknown node.`);
      continue;
    }
    outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge.to]);
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
  }

  const ready = [...indegree].filter(([, degree]) => degree === 0).map(([id]) => id);
  let visited = 0;
  for (let cursor = 0; cursor < ready.length; cursor++) {
    const id = ready[cursor];
    if (id === undefined) continue;
    visited++;
    for (const next of outgoing.get(id) ?? []) {
      const degree = indegree.get(next);
      if (degree === undefined) continue;
      indegree.set(next, degree - 1);
      if (degree === 1) ready.push(next);
    }
  }
  if (visited !== ids.size)
    issues.push("Plan contains a dependency cycle. Remove an edge to make the DAG acyclic.");
  return issues;
}

const phaseAllow: Record<LessonPhase, readonly string[]> = {
  probe: ["plan_init", "calc_verify", "update_board", "transition_phase"],
  plan: ["plan_init", "calc_verify", "update_board", "transition_phase"],
  teach: ["ask_check", "ask_rule", "calc_verify", "update_board", "transition_phase"],
  practice: ["pose_problem", "calc_verify", "update_board", "transition_phase"],
};

function batchDenial(context: string): ToolDecision {
  return {
    allowed: false,
    message: `Invalid batch context: ${context}. Rebuild the pending tool-call batch before continuing.`,
  };
}

export function decideToolCall(
  state: LessonState,
  toolName: string,
  batchContext: BatchContext,
  args?: Readonly<Record<string, unknown>>,
): ToolDecision {
  if (!toolNames.includes(toolName as (typeof toolNames)[number]))
    return {
      allowed: false,
      message: `Unknown tool '${toolName}'. Available tools: ${toolNames.join(", ")}. Call one of these tools instead.`,
    };

  const currentIndex = batchContext.calls.findIndex(
    (call) => call.toolCallId === batchContext.currentCallId,
  );
  if (currentIndex < 0)
    return batchDenial(`current call '${batchContext.currentCallId}' is not present`);
  if (batchContext.calls[currentIndex]?.name !== toolName)
    return batchDenial(`current call '${batchContext.currentCallId}' does not match '${toolName}'`);
  if (batchContext.suspendedCallId) {
    const suspendedIndex = batchContext.calls.findIndex(
      (call) => call.toolCallId === batchContext.suspendedCallId,
    );
    if (suspendedIndex < 0)
      return batchDenial(`suspended call '${batchContext.suspendedCallId}' is not present`);
    if (currentIndex > suspendedIndex)
      return {
        allowed: false,
        message: `The batch is suspended by call '${batchContext.suspendedCallId}'. Resume only after the learner responds; do not call '${toolName}' now.`,
      };
  }

  if (!phaseAllow[state.phase].includes(toolName)) {
    const next =
      state.phase === "probe"
        ? `call transition_phase('plan'), record a DAG with plan_init, then call transition_phase('teach')`
        : state.phase === "plan"
          ? `call transition_phase('teach')`
          : state.phase === "teach"
            ? `complete an ask_check answer-and-judge loop, then transition_phase('practice')`
            : `use pose_problem for practice questions, or continue with calc_verify or update_board`;
    return {
      allowed: false,
      message: `Current phase is '${state.phase}'. To use ${toolName}, ${next}.`,
    };
  }
  if (
    toolName === "pose_problem" &&
    !state.plan?.nodes.some(
      (node) =>
        node.core && node.nodeId === args?.nodeId && state.completedChecks.includes(node.nodeId),
    )
  ) {
    return {
      allowed: false,
      message: "pose_problem requires a core nodeId with a passed ask_check.",
    };
  }
  return { allowed: true };
}

const nextPhases: Record<LessonPhase, readonly LessonPhase[]> = {
  probe: ["plan"],
  plan: ["teach"],
  teach: ["practice"],
  practice: [],
};

export function acceptedRuleNode(state: LessonState): string | undefined {
  const latest = state.ruleAttempts?.at(-1);
  return latest?.status === "accepted" ? latest.nodeId : undefined;
}

/** Shared independently of the S-only masking, suspension and key policy. */
export function ruleGateIssue(
  state: LessonState,
  toolName: string,
  args: Readonly<Record<string, unknown>>,
  round: number,
): string | undefined {
  const accepted = acceptedRuleNode(state);
  if (toolName === "ask_rule") {
    if (state.phase !== "teach" || state.suspended || state.ruleRequest || accepted)
      return "ask_rule needs teach, no open question or check, and no accepted rule yet.";
    if (!state.plan?.nodes.some((node) => node.core && node.nodeId === args.nodeId))
      return "ask_rule requires a core nodeId from the plan.";
  }
  if (toolName === "update_board" && !accepted)
    return "The public board is locked until the learner has stated an accepted rule.";
  if (
    toolName === "pose_problem" &&
    (state.phase !== "practice" || accepted !== args.nodeId || !accepted)
  )
    return "Transfer requires practice and the core node with an accepted ask_rule answer.";
  if (toolName === "transition_phase") {
    if (args.ruleExpressed !== undefined) {
      const attempt = state.ruleAttempts?.at(-1);
      if (
        state.phase !== "teach" ||
        args.phase !== "teach" ||
        attempt?.answerRound !== round ||
        attempt.status !== "candidate"
      )
        return "ruleExpressed can only judge a fresh, non-parrot ask_rule candidate in teach.";
    }
    if (args.phase === "practice" && !accepted)
      return "Before practice, receive and accept the learner's own rule with ask_rule.";
  }
}

export function transitionPhase(
  state: LessonState,
  phase: LessonPhase,
  practiceEvidence: "passed-check" | "taught-node" = "passed-check",
): { state: LessonState; issues: string[] } {
  const issues: string[] = [];
  if (phase === state.phase) return { state, issues };
  if (!nextPhases[state.phase].includes(phase))
    issues.push(
      `Cannot transition from '${state.phase}' to '${phase}'. Move forward through the lesson phases.`,
    );
  if (phase === "teach" && (!state.plan || validatePlan(state.plan).length > 0))
    issues.push(
      "Before teach, call plan_init with a non-empty acyclic DAG of unique nodeIds and edges.",
    );
  if (phase === "practice") {
    const passed = practiceEvidence === "passed-check";
    const evidence = passed ? state.completedChecks : (state.taughtNodes ?? []);
    const ruleNode = acceptedRuleNode(state);
    if (
      state.phase !== "teach" ||
      state.suspended !== undefined ||
      !state.plan?.nodes.some(
        (node) => node.core && node.nodeId === ruleNode && evidence.includes(node.nodeId),
      )
    )
      issues.push(
        passed
          ? "Before practice, finish any suspended task and pass ask_check for the accepted rule's core nodeId."
          : "Before practice, post ask_check for the accepted rule's core nodeId in teach and wait for a learner reply.",
      );
  }
  return { state: issues.length > 0 ? state : { ...state, phase }, issues };
}
