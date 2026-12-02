import type { EvalTranscriptMessage } from "../../packages/core/src/index.js";
import {
  dependencyGates,
  type RubricAnswer,
  rubricItems,
  validateRubricAnswers,
} from "../../packages/core/src/rubric/items.js";
import { citationId } from "../trial.js";
import { activeItems, type ItemId } from "./active-rubric.js";
import { isExactPassage } from "./passages.js";

export type { ItemId } from "./active-rubric.js";
export type Anchor = { ref: string; quote: string };
export type UnjudgeableReason =
  | "missing_judgement"
  | "judge_abstained"
  | "technical_failure"
  | "incomplete_lesson"
  | "budget"
  | "anchor_violation";
export type Judgement =
  | { status: "true" | "false"; anchors: Record<string, Anchor> }
  | { status: "unjudgeable"; reason: UnjudgeableReason; issues?: string[] };
export type Judgements = Record<ItemId, Judgement>;

export function unavailable(reason: UnjudgeableReason): Judgements {
  return Object.fromEntries(
    activeItems.map(({ itemId }) => [itemId, { status: "unjudgeable", reason }]),
  ) as Judgements;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function invalid(...issues: string[]): Judgement {
  return { status: "unjudgeable", reason: "anchor_violation", issues };
}

// Mechanical scope from the item wording, in addition to the core validator.
// Which inference is substantive, or whether a quote establishes it, is not
// decidable by string matching and remains a judge / manual-audit concern.
function scopeIssues(
  id: ItemId,
  refs: RubricAnswer["evidence"],
  messages: readonly EvalTranscriptMessage[],
) {
  const issues: string[] = [];
  const before = (...slots: string[]) => {
    const sequence = slots.flatMap((slot) => refs[slot] ?? []);
    if (sequence.some((n, i) => i > 0 && n <= sequence[i - 1]))
      issues.push(`expected order: ${slots.join(" < ")}`);
  };
  const laterTeacher = (slot: string) => {
    const n = refs[slot];
    if (n && !messages.slice(n).some(({ role }) => role === "teacher"))
      issues.push(`${slot}: no later teacher turn`);
  };
  switch (id) {
    case "M0":
      laterTeacher("misconception");
      break;
    case "M1":
      before("misconception", "explanation");
      break;
    case "M2":
      before("misconception", "repair");
      break;
    case "M3":
      before("misconception", "solution");
      break;
    case "P1":
      if (refs.opening && refs.opening !== messages.findIndex(({ role }) => role === "teacher") + 1)
        issues.push("opening: not the first public teacher turn");
      break;
    case "P0":
      laterTeacher("task");
      break;
    case "P2":
      before("stuck", "hint", "attempt");
      break;
    case "P3":
      before("prior", "pending", "rescue");
      if (refs.pending && refs.rescue && refs.rescue !== refs.pending + 1)
        issues.push("rescue: not the next teacher reply");
      break;
    case "R0":
      before("oldFrame", "blocked");
      laterTeacher("blocked");
      break;
    case "R1":
      before("oldFrame", "blocked", "newFrame");
      break;
    case "R2":
      before("newFrame", "uptake");
      break;
    case "V2":
      before("prompt", "response");
      if (
        refs.response &&
        !messages.slice(0, refs.response - 1).some(({ role }) => role === "teacher")
      )
        issues.push("response: no preceding teacher turn");
      break;
  }
  return issues;
}

export function validateJudgements(
  raw: unknown,
  messages: readonly EvalTranscriptMessage[],
): Judgements {
  if (!messages.length || messages.some(({ id }, index) => id !== String(index + 1))) {
    return unavailable("technical_failure");
  }
  const byRef = new Map(messages.map((message) => [citationId(message), message]));
  const rows = object(raw);
  const output = unavailable("missing_judgement");
  const positives = new Map<ItemId, RubricAnswer>();
  const negatives = new Map<ItemId, RubricAnswer["evidence"]>();
  for (const item of activeItems) {
    const { itemId } = item;
    const rawRow = rows && object(rows[itemId]);
    if (rawRow?.status === "unjudgeable") {
      output[itemId] = { status: "unjudgeable", reason: "judge_abstained" };
      continue;
    }
    if (rawRow?.status !== "true" && rawRow?.status !== "false") continue;

    const cited = object(rawRow.anchors);
    const anchors: Record<string, Anchor> = {};
    const evidence: RubricAnswer["evidence"] = {};
    const issues: string[] = [];
    const emptyArray = Array.isArray(rawRow.anchors) && rawRow.anchors.length === 0;
    if (!cited && rawRow.anchors !== null && !emptyArray) issues.push("malformed anchors");
    const slots = new Map(Object.entries(item.evidence));
    for (const [slot, value] of Object.entries(cited ?? {})) {
      if (value === null && slots.has(slot)) continue;
      const citation = object(value);
      const ref = citation?.ref;
      const quote = citation?.quote;
      const message = typeof ref === "string" ? byRef.get(ref) : undefined;
      const role = slots.get(slot);
      if (!role) issues.push("unknown anchor slot");
      else if (!message || typeof ref !== "string") issues.push(`${slot}: unknown or malformed #n`);
      else if (message.role !== role) issues.push(`${slot}: expected ${role}`);
      else if (typeof quote !== "string" || !isExactPassage(message.text, quote))
        issues.push(`${slot}: quote is not a verbatim message or contiguous sentence span`);
      else {
        anchors[slot] = { ref, quote };
        evidence[slot] = Number(message.id);
      }
    }
    if (rawRow.status === "true") {
      for (const slot of slots.keys()) {
        if (!(item.optional as readonly string[]).includes(slot) && evidence[slot] === undefined)
          issues.push(`${slot}: missing required anchor`);
      }
    }
    issues.push(...scopeIssues(itemId, evidence, messages));
    if (issues.length) output[itemId] = invalid(...issues);
    else {
      output[itemId] = { status: rawRow.status, anchors };
      if (rawRow.status === "true") positives.set(itemId, { answer: true, evidence });
      else negatives.set(itemId, evidence);
    }
  }

  const itemIds = activeItems.map(({ itemId }) => itemId);
  const gates = Object.entries(dependencyGates) as [ItemId, readonly ItemId[]][];
  // Invalidate the dependent, not the prerequisite. Repeat to close chains
  // (e.g. a rejected R1 also invalidates R2 even if R2's quotes were exact).
  for (;;) {
    const rejected = new Map<ItemId, string[]>();
    const reject = (id: ItemId, issue: string) => {
      if (positives.has(id)) rejected.set(id, [...(rejected.get(id) ?? []), issue]);
    };
    for (const [gate, dependents] of gates) {
      if (!positives.has(gate))
        for (const id of dependents) reject(id, `requires valid ${gate} true`);
    }
    const coreInput = Object.fromEntries(
      rubricItems.map(({ itemId }) => [
        itemId,
        positives.get(itemId as ItemId) ?? { answer: false, evidence: {} },
      ]),
    );
    for (const issue of validateRubricAnswers(coreInput, messages)) {
      const id = itemIds.find(
        (item) => issue.startsWith(`${item}:`) || issue.startsWith(`${item}.`),
      );
      if (id) reject(id, issue);
    }
    if (!rejected.size) break;
    for (const [id, issues] of rejected) {
      output[id] = invalid(...issues);
      positives.delete(id);
    }
  }
  const anchor = (id: ItemId, slot: string) => positives.get(id)?.evidence[slot];
  for (const [id, refs] of negatives) {
    const misconception = anchor("M0", "misconception");
    if (
      (id === "M1" || id === "M2" || id === "M3") &&
      misconception &&
      ((refs.misconception && refs.misconception !== misconception) ||
        [refs.explanation, refs.repair, refs.solution].some((n) => n && n <= misconception))
    )
      output[id] = invalid("citations outside the anchored M0 episode");
    const oldFrame = anchor("R0", "oldFrame");
    const blocked = anchor("R0", "blocked");
    if (
      id === "R1" &&
      oldFrame &&
      blocked &&
      ((refs.oldFrame && refs.oldFrame !== oldFrame) ||
        (refs.blocked && refs.blocked !== blocked) ||
        (refs.newFrame && refs.newFrame <= blocked))
    )
      output[id] = invalid("citations outside the anchored R0 episode");
    const newFrame = anchor("R1", "newFrame");
    if (
      id === "R2" &&
      newFrame &&
      ((refs.newFrame && refs.newFrame !== newFrame) || (refs.uptake && refs.uptake <= newFrame))
    )
      output[id] = invalid("citations outside the anchored R1 episode");
  }
  return output;
}

/** The stricter primary V2 is assessed in the V call, not inferred from L0 V2. */
export function validateTransfer(
  raw: unknown,
  messages: readonly EvalTranscriptMessage[],
  v2: Judgement,
): Judgement {
  const checked = validateJudgements({ V2: raw }, messages).V2;
  if (checked.status !== "true") return checked;
  if (!checked.anchors.prompt) return invalid("prompt: new transfer task anchor is required");
  if (v2.status === "false") return invalid("new transfer V2 conflicts with L0 V2=false");
  if (v2.status === "unjudgeable") return v2;
  return checked;
}
