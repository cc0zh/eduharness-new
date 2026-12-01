import { StringEnum } from "@earendil-works/pi-ai";
import type {
  JsonValue,
  LessonPhase,
  NativeMessage,
  PersistedMessage,
  SessionRecord,
} from "./types.js";

const obj = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const str = { type: "string" } as const;
const strings = { type: "array", items: str } as const;

/** Static schemas only. Runtime effects are supplied by the server, never by core. */
type StaticTool = {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly executionMode?: "sequential";
  readonly parameters: object;
};
export const staticTools = Object.freeze([
  {
    name: "ask_check",
    label: "Ask a check question",
    description: "Ask the learner to check a core concept.",
    executionMode: "sequential",
    parameters: obj(
      {
        nodeId: str,
        questionType: StringEnum(["diagnostic", "retrieval", "transfer"] as const),
        stem: str,
        committedKey: str,
        misconceptionTargets: strings,
      },
      ["nodeId", "questionType", "stem", "committedKey", "misconceptionTargets"],
    ),
  },
  {
    name: "calc_verify",
    label: "Verify a calculation",
    description: "Check a calculation without exposing internal reasoning.",
    parameters: obj({ expression: str, expected: str }, ["expression", "expected"]),
  },
  {
    name: "plan_init",
    label: "Initialize lesson plan",
    description: "Set a dependency graph for the lesson.",
    parameters: obj(
      {
        nodes: {
          type: "array",
          items: obj({ nodeId: str, objective: str, core: { type: "boolean" } }, [
            "nodeId",
            "objective",
            "core",
          ]),
        },
        edges: { type: "array", items: obj({ from: str, to: str }, ["from", "to"]) },
      },
      ["nodes", "edges"],
    ),
  },
  {
    name: "pose_problem",
    label: "Pose a transfer problem",
    description: "Pose a problem and suspend until the learner answers.",
    executionMode: "sequential",
    parameters: obj({ transferContext: str, rubric: str, committedKey: str }, [
      "transferContext",
      "rubric",
      "committedKey",
    ]),
  },
  {
    name: "transition_phase",
    label: "Transition lesson phase",
    description: "Move to the next lesson phase when its prerequisites hold.",
    parameters: obj({ phase: StringEnum(["probe", "plan", "teach", "practice"] as const) }, [
      "phase",
    ]),
  },
  {
    name: "update_board",
    label: "Update lesson board",
    description: "Record learner-facing progress.",
    parameters: obj({ text: str }, ["text"]),
  },
] satisfies readonly StaticTool[]);

export const toolNames = Object.freeze(staticTools.map((tool) => tool.name));

/** Stable FNV-1a 64-bit identifier over canonical JSON; deliberately uses no Node crypto. */
export function hashStaticPrefix(prefix: string, tools: readonly unknown[] = staticTools): string {
  const input = JSON.stringify({ tools, prefix });
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    hash = BigInt.asUintN(64, (hash ^ BigInt(code & 0xff)) * 0x100000001b3n);
    if (code > 0xff) hash = BigInt.asUintN(64, (hash ^ BigInt(code >>> 8)) * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, "0");
}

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
  readonly plan?: PlanGraph;
  readonly completedChecks: readonly string[];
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
export interface BatchContext {
  readonly calls: readonly string[];
  readonly suspendedTool?: string;
}
export type ToolDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly message: string };

export function validatePlan(plan: PlanGraph): string[] {
  const issues: string[] = [];
  const ids = new Set<string>();
  for (const node of plan.nodes) {
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(node.nodeId))
      issues.push(`Invalid nodeId '${node.nodeId}'. Use letters, digits, '_' or '-'.`);
    if (ids.has(node.nodeId)) issues.push(`Duplicate nodeId '${node.nodeId}'.`);
    ids.add(node.nodeId);
  }
  const edges = new Set<string>();
  const outgoing = new Map<string, string[]>();
  for (const edge of plan.edges) {
    const key = `${edge.from}\0${edge.to}`;
    if (edges.has(key)) issues.push(`Duplicate edge '${edge.from}' -> '${edge.to}'.`);
    edges.add(key);
    if (!ids.has(edge.from) || !ids.has(edge.to))
      issues.push(`Edge '${edge.from}' -> '${edge.to}' references an unknown node.`);
    outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge.to]);
  }
  const visiting = new Set<string>(),
    visited = new Set<string>();
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    visiting.add(id);
    for (const next of outgoing.get(id) ?? []) if (visit(next)) return true;
    visiting.delete(id);
    visited.add(id);
    return false;
  };
  if ([...ids].some(visit))
    issues.push("Plan contains a dependency cycle. Remove an edge to make the DAG acyclic.");
  return issues;
}

const phaseAllow: Record<LessonPhase, readonly string[]> = {
  probe: ["plan_init", "calc_verify", "update_board", "transition_phase"],
  plan: ["plan_init", "calc_verify", "update_board", "transition_phase"],
  teach: ["ask_check", "calc_verify", "update_board", "transition_phase"],
  practice: ["pose_problem", "ask_check", "calc_verify", "update_board", "transition_phase"],
};
export function decideToolCall(
  state: LessonState,
  toolName: string,
  batchContext: BatchContext,
): ToolDecision {
  const current = batchContext.suspendedTool
    ? batchContext.calls.indexOf(batchContext.suspendedTool)
    : -1;
  if (current >= 0 && batchContext.calls.slice(current + 1).includes(toolName))
    return {
      allowed: false,
      message: `The batch is suspended by '${batchContext.suspendedTool}'. Resume after the learner responds; do not call '${toolName}' now.`,
    };
  if (!(phaseAllow[state.phase] ?? []).includes(toolName)) {
    const next =
      state.phase === "probe"
        ? "plan_init and transition_phase('teach')"
        : state.phase === "plan"
          ? "transition_phase('teach')"
          : state.phase === "teach"
            ? "complete an ask_check loop and transition_phase('practice')"
            : "continue with pose_problem";
    return {
      allowed: false,
      message: `Current phase is '${state.phase}'. Call ${next} before ${toolName}.`,
    };
  }
  return { allowed: true };
}

export function transitionPhase(
  state: LessonState,
  phase: LessonPhase,
): { state: LessonState; issues: string[] } {
  const issues: string[] = [];
  if (phase === "teach" && (!state.plan || validatePlan(state.plan).length))
    issues.push(
      "Before teach, call plan_init with a valid acyclic DAG of unique nodeIds and edges.",
    );
  if (
    phase === "practice" &&
    !state.plan?.nodes.some((n) => n.core && state.completedChecks.includes(n.nodeId))
  )
    issues.push(
      "Before practice, complete an ask_check answer-and-judge loop for at least one core nodeId.",
    );
  return { state: issues.length ? state : { ...state, phase }, issues };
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
    : "reject: no suspended check";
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
    if (state.suspended || !event.transferContext || !event.rubric || !event.committedKey)
      return state;
    return keepCommitted({
      ...state,
      suspended: {
        kind: "pose_problem",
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

function copyMessage(m: NativeMessage): NativeMessage {
  return structuredClone(m);
}
const textContent = (
  blocks: readonly (
    | { type: "text"; text: string }
    | { type: "image"; data: string; mimeType: string }
  )[],
) =>
  blocks
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");
function familyOf(m: NativeMessage): string | undefined {
  return m.role === "assistant" ? `${m.provider}/${m.model}` : undefined;
}
/** Repairs native records in ordered passes without mutating caller data. */
export function toLlmMessages(input: readonly NativeMessage[], family?: string): NativeMessage[] {
  const ids = new Set<string>();
  let serial = 0;
  const callMap = new Map<string, string[]>();
  const occurrence = new Map<string, number>();
  const calls: {
    id: string;
    name: string;
    timestamp: number;
    legal: boolean;
    outcome?: NativeMessage;
  }[] = [];
  const prepared = input.map((original): NativeMessage | null => {
    const m = copyMessage(original);
    if (m.role !== "assistant") return m;
    const content = m.content
      .filter((block) => block.type !== "toolCall" || !block.argumentsError)
      .map((block) => {
        if (block.type !== "toolCall") return block;
        let id = block.id;
        while (!id || ids.has(id)) id = `${block.id || "call"}_${++serial}`;
        ids.add(id);
        callMap.set(block.id, [...(callMap.get(block.id) ?? []), id]);
        calls.push({
          id,
          name: block.name,
          timestamp: m.timestamp,
          legal:
            block.arguments !== null &&
            typeof block.arguments === "object" &&
            !Array.isArray(block.arguments),
        });
        return { ...block, id };
      });
    if (
      (m.stopReason === "aborted" || m.stopReason === "error") &&
      !content.some((b) => b.type === "text" && b.text.trim()) &&
      !content.some((b) => b.type === "toolCall")
    )
      return null;
    return { ...m, content };
  });
  const remapped: NativeMessage[] = [];
  for (const m of prepared) {
    if (!m) continue;
    if (m.role === "toolResult") {
      const idsForCall = callMap.get(m.toolCallId) ?? [];
      const n = occurrence.get(m.toolCallId) ?? 0;
      occurrence.set(m.toolCallId, n + 1);
      const id = idsForCall[n];
      if (id) {
        const call = calls.find((c) => c.id === id);
        if (call) call.outcome = { ...m, toolCallId: id };
      }
      continue;
    }
    if (m.role === "assistant") {
      const validIds = new Set(calls.filter((c) => c.legal).map((c) => c.id));
      const filtered = m.content.filter((b) => b.type !== "toolCall" || validIds.has(b.id));
      if (!filtered.length && m.stopReason === "aborted") continue;
      remapped.push({ ...m, content: filtered });
    } else remapped.push(m);
  }
  const completed: NativeMessage[] = [];
  for (const m of remapped) {
    completed.push(m);
    if (m.role !== "assistant") continue;
    const batchCalls = m.content.filter(
      (b): b is Extract<typeof b, { type: "toolCall" }> => b.type === "toolCall",
    );
    for (const b of batchCalls) {
      const call = calls.find((c) => c.id === b.id && c.timestamp === m.timestamp);
      if (call?.outcome) completed.push(call.outcome);
      else if (call?.legal && (m.stopReason === "aborted" || m.stopReason === "error"))
        completed.push({
          role: "toolResult",
          timestamp: m.timestamp,
          toolCallId: b.id,
          toolName: b.name,
          content: [{ type: "text", text: "[Interrupted by learner before completion]" }],
          isError: true,
        });
    }
  }
  // Merge adjacent compatible assistant turns and aggregate adjacent tool results.
  const merged: NativeMessage[] = [];
  for (const m of completed) {
    const last = merged.at(-1);
    if (last?.role === "assistant" && m.role === "assistant" && familyOf(last) === familyOf(m))
      merged[merged.length - 1] = { ...m, content: [...last.content, ...m.content] };
    else if (last?.role === "user" && m.role === "user") {
      const blocks = (message: Extract<NativeMessage, { role: "user" }>) =>
        typeof message.content === "string"
          ? [{ type: "text" as const, text: message.content }]
          : message.content;
      merged[merged.length - 1] = {
        ...m,
        content: [...blocks(last), ...blocks(m)],
        thought: [last.thought, m.thought].filter(Boolean).join("\n") || undefined,
        confidence: m.confidence ?? last.confidence,
      };
    } else if (last?.role === "toolResult" && m.role === "toolResult") merged.push(m);
    else merged.push(m);
  }
  const target = family?.split(/[/:]/)[0]?.toLowerCase();
  return merged.map((m) => {
    if (
      m.role !== "assistant" ||
      !target ||
      familyOf(m)?.split(/[/:]/)[0]?.toLowerCase() === target
    )
      return m;
    return {
      ...m,
      content: m.content.map((b) => {
        if (b.type === "thinking") {
          const { thinkingSignature: _signature, ...rest } = b;
          return rest;
        }
        if (b.type === "text") {
          const { textSignature: _signature, ...rest } = b;
          return rest;
        }
        if (b.type === "toolCall") {
          const { thoughtSignature: _signature, ...rest } = b;
          return rest;
        }
        return b;
      }),
    };
  });
}

export function validateWireMessages(messages: readonly unknown[], family: string): string[] {
  const issues: string[] = [];
  const f = family.toLowerCase();
  const rows = messages.map((v) =>
    v && typeof v === "object" ? (v as Record<string, unknown>) : {},
  );
  if (!rows.length) return [];
  if (f.includes("anthropic"))
    rows.forEach((m, i) => {
      const blocks = Array.isArray(m.content) ? (m.content as Record<string, unknown>[]) : [];
      for (const b of blocks.filter((x) => x.type === "tool_use"))
        if (
          !rows.some(
            (r) =>
              r.role === "user" &&
              Array.isArray(r.content) &&
              (r.content as Record<string, unknown>[]).some(
                (x) => x.type === "tool_result" && x.tool_use_id === b.id,
              ),
          )
        )
          issues.push(`message ${i}: missing paired Anthropic tool_result`);
    });
  if (f.includes("openai"))
    rows.forEach((m, i) => {
      const calls = Array.isArray(m.tool_calls) ? (m.tool_calls as Record<string, unknown>[]) : [];
      for (const c of calls)
        if (!rows.some((r) => r.role === "tool" && r.tool_call_id === c.id))
          issues.push(`message ${i}: missing OpenAI tool response`);
    });
  if (f.includes("deepseek"))
    rows.forEach((m, i) => {
      if (m.role !== "assistant") return;
      if (typeof m.reasoning_content !== "string")
        issues.push(`message ${i}: missing DeepSeek reasoning_content`);
      const calls = Array.isArray(m.tool_calls) ? m.tool_calls : [];
      const previous = rows[i - 1];
      const previousCalls =
        previous?.role === "assistant" && Array.isArray(previous.tool_calls)
          ? previous.tool_calls
          : [];
      if (calls.length && previousCalls.length)
        issues.push(`message ${i}: unaggregated DeepSeek multi-call response`);
    });
  if (f.includes("gemini")) {
    const isAssistant = (role: unknown) => role === "model" || role === "assistant";
    for (let i = 1; i < rows.length; i++)
      if (isAssistant(rows[i - 1]?.role) && isAssistant(rows[i]?.role))
        issues.push(`message ${i}: adjacent Gemini assistant messages`);
    for (let i = 0; i < rows.length; i++) {
      const m = rows[i];
      if (!m) continue;
      if (!isAssistant(m.role)) continue;
      const calls = Array.isArray(m.functionCalls) ? m.functionCalls.length : 0;
      const response = rows[i + 1];
      const responses =
        response?.role === "function" && Array.isArray(response.parts)
          ? response.parts.filter((p) => (p as Record<string, unknown>).functionResponse).length
          : 0;
      if (calls !== responses)
        issues.push(`message ${i}: Gemini function call/response count mismatch`);
    }
  }
  return issues;
}

export interface ViewProjection {
  readonly dialogue: readonly { role: "assistant" | "user"; text: string }[];
  readonly xray: readonly PersistedMessage[];
  readonly phase: LessonPhase;
}
export function projectView(
  session: SessionRecord,
  records: readonly PersistedMessage[],
): ViewProjection {
  const dialogue: { role: "assistant" | "user"; text: string }[] = [];
  const redact = (text: string) =>
    session.committedKey ? text.split(session.committedKey).join("[redacted]") : text;
  for (const { message } of [...records].sort(
    (a, b) => a.seq - b.seq || a.messageId.localeCompare(b.messageId),
  )) {
    if (message.role === "user") {
      const text =
        typeof message.content === "string" ? message.content : textContent(message.content);
      dialogue.push({ role: "user", text: redact(text) });
    }
    if (message.role === "assistant") {
      const parts = message.content.filter((b) => b.type === "text").map((b) => b.text);
      for (const block of message.content) {
        if (block.type !== "toolCall") continue;
        if (block.name === "update_board" && typeof block.arguments.text === "string")
          parts.push(block.arguments.text);
        if (block.name === "ask_check" && typeof block.arguments.stem === "string")
          parts.push(block.arguments.stem);
        if (block.name === "pose_problem" && typeof block.arguments.transferContext === "string")
          parts.push(block.arguments.transferContext);
      }
      const text = redact(parts.join("\n"));
      if (text) dialogue.push({ role: "assistant", text });
    }
  }
  const strict: { role: "assistant" | "user"; text: string }[] = [];
  for (const entry of dialogue) {
    const safeText = redact(entry.text);
    const prev = strict.at(-1);
    if (prev?.role === entry.role) prev.text += `\n${safeText}`;
    else strict.push({ ...entry, text: safeText });
  }
  return {
    dialogue: strict,
    xray: [...records].sort((a, b) => a.seq - b.seq || a.messageId.localeCompare(b.messageId)),
    phase: session.phase,
  };
}

export interface EvalTranscriptMessage {
  readonly id: string;
  readonly role: "teacher" | "learner";
  readonly text: string;
}
export function projectEvalTranscript(
  records: readonly PersistedMessage[],
): EvalTranscriptMessage[] {
  const sorted = [...records].sort(
    (a, b) => a.seq - b.seq || a.messageId.localeCompare(b.messageId),
  );
  const lines: { role: "teacher" | "learner"; text: string }[] = [];
  const append = (role: "teacher" | "learner", text: string) => {
    if (!text) return;
    const last = lines[lines.length - 1];
    if (last?.role === role) last.text += `\n${text}`;
    else lines.push({ role, text });
  };
  for (const { message } of sorted) {
    if (message.role === "assistant") {
      const parts = message.content.filter((b) => b.type === "text").map((b) => b.text);
      for (const b of message.content)
        if (b.type === "toolCall" && b.name === "update_board")
          parts.push(String(b.arguments.text ?? ""));
      for (const b of message.content)
        if (b.type === "toolCall" && b.name === "ask_check")
          parts.push(String(b.arguments.stem ?? ""));
      for (const b of message.content)
        if (b.type === "toolCall" && b.name === "pose_problem")
          parts.push(String(b.arguments.transferContext ?? ""));
      append("teacher", parts.filter(Boolean).join("\n"));
    } else if (message.role === "user") {
      const text =
        typeof message.content === "string" ? message.content : textContent(message.content);
      append(
        "learner",
        [
          text ? `[作答] ${text}` : "",
          message.thought ? `[思路] ${message.thought}` : "",
          message.confidence === undefined ? "" : `[置信度] ${message.confidence}`,
        ]
          .filter(Boolean)
          .join("\n"),
      );
    } else if (
      message.role === "toolResult" &&
      ["ask_check", "pose_problem"].includes(message.toolName)
    )
      continue;
  }
  return lines.map((line, i) => ({ id: String(i + 1), role: line.role, text: line.text }));
}

export type { JsonValue };
