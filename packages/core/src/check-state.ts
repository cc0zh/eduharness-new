import type { RuleAttempt } from "./rule-evidence.js";
import type { LessonPhase } from "./types.js";

export interface PlanNode {
  readonly nodeId: string;
  readonly objective: string;
  readonly core: boolean;
}

export interface PlanGraph {
  readonly nodes: readonly PlanNode[];
  readonly edges: readonly { readonly from: string; readonly to: string }[];
}

export interface LessonState {
  readonly phase: LessonPhase;
  readonly turnsInPhase?: number;
  readonly plan?: PlanGraph;
  readonly completedChecks: readonly string[];
  /** In B/C, a posted check is eligible once a later learner message is admitted. */
  readonly postedTeachChecks?: readonly { readonly nodeId: string; readonly studentTurn: number }[];
  /** Coverage confirmed on entry to practice, not mastery. */
  readonly taughtNodes?: readonly string[];
  /** A separately budgeted learner turn, shared across arms; no answer key or S-only suspension. */
  readonly ruleRequest?: { readonly nodeId: string };
  readonly ruleAttempts?: readonly RuleAttempt[];
  readonly ruleGateDenials?: number;
  readonly suspended?: {
    readonly kind: "ask_check" | "pose_problem";
    readonly nodeId?: string;
    readonly questionType?: "diagnostic" | "retrieval" | "transfer";
    readonly misconceptionTargets?: readonly string[];
    readonly rubric?: string;
    readonly committedKey: string;
    readonly prompt: string;
    readonly answer?: string;
    readonly judged?: boolean;
  };
  readonly committedKey: string | null;
}

export type CheckEvent =
  | {
      readonly type: "ask_check";
      readonly nodeId: string;
      readonly questionType: "diagnostic" | "retrieval" | "transfer";
      readonly stem: string;
      readonly committedKey: string;
      readonly misconceptionTargets: readonly string[];
    }
  | {
      readonly type: "pose_problem";
      readonly nodeId: string;
      readonly transferContext: string;
      readonly rubric: string;
      readonly committedKey: string;
    }
  | { readonly type: "answer"; readonly answer: string }
  | { readonly type: "judge"; readonly correct: boolean };

export function describeCheckTransition(state: LessonState, event: CheckEvent): string {
  if (event.type === "ask_check") return `suspend:ask_check:${event.nodeId}:${event.stem}`;
  if (event.type === "pose_problem") return `suspend:pose_problem:${event.transferContext}`;
  if (event.type === "answer")
    return state.suspended ? `answer:${event.answer}` : "reject: no suspended task";
  return state.suspended
    ? `judge:${event.correct ? "correct" : "incorrect"}`
    : "reject: no suspended task";
}

export function applyCheckTransition(state: LessonState, event: CheckEvent): LessonState {
  const keepCommitted = <T extends LessonState>(next: T): T =>
    state.committedKey === null ? next : { ...next, committedKey: state.committedKey };
  if (event.type === "ask_check") {
    if (
      state.suspended ||
      !event.nodeId.trim() ||
      !event.stem.trim() ||
      !event.committedKey ||
      !["diagnostic", "retrieval", "transfer"].includes(event.questionType) ||
      !Array.isArray(event.misconceptionTargets) ||
      !event.misconceptionTargets.every((target) => typeof target === "string")
    )
      return state;
    return keepCommitted({
      ...state,
      suspended: {
        kind: "ask_check",
        nodeId: event.nodeId,
        questionType: event.questionType,
        misconceptionTargets: [...event.misconceptionTargets],
        prompt: event.stem,
        committedKey: event.committedKey,
      },
      committedKey: state.committedKey ?? event.committedKey,
    });
  }
  if (event.type === "pose_problem") {
    if (
      state.suspended ||
      !event.transferContext.trim() ||
      !event.rubric.trim() ||
      !event.committedKey
    )
      return state;
    return keepCommitted({
      ...state,
      suspended: {
        kind: "pose_problem",
        nodeId: event.nodeId,
        prompt: event.transferContext,
        rubric: event.rubric,
        committedKey: event.committedKey,
      },
      committedKey: state.committedKey ?? event.committedKey,
    });
  }
  if (event.type === "judge" && (!state.suspended || state.suspended.answer === undefined))
    return state;
  if (event.type === "answer")
    return state.suspended
      ? { ...state, suspended: { ...state.suspended, answer: event.answer } }
      : state;
  if (!state.suspended) return state;
  const next = {
    ...state,
    suspended: undefined,
    completedChecks:
      event.correct &&
      state.suspended.kind === "ask_check" &&
      state.suspended.nodeId &&
      state.plan?.nodes.some((node) => node.nodeId === state.suspended?.nodeId && node.core)
        ? [...new Set([...state.completedChecks, state.suspended.nodeId])]
        : state.completedChecks,
    committedKey: state.committedKey ?? state.suspended.committedKey,
  };
  return keepCommitted(next);
}
