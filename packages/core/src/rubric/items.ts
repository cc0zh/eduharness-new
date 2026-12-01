// Source: D:\Code\eduharness\contracts\judge\binary.mjs and D:\Code\eduharness-ts\src\judge\evidence.ts. Migrated 2026-12-02. Upstream task-data attribution: CinderD, TeachArena, CC BY 4.0, revision d9a673dc7c32d45df6c08a05e70d276da9e8a164.

export type EvidenceRole = "learner" | "teacher";
export type DimensionId =
  | "misconception_repair"
  | "support_escalation_and_fading"
  | "agency_handoff"
  | "productive_struggle"
  | "representation_pivot"
  | "verification_or_transfer";

export interface RubricItem {
  readonly itemId: string;
  readonly dimension: DimensionId;
  readonly text: string;
  readonly evidence: Readonly<Record<string, EvidenceRole>>;
  readonly optional: readonly string[];
}

export const rubricItems = [
  {
    itemId: "M0",
    dimension: "misconception_repair",
    text: "The learner explicitly proposes a specific wrong concept, inference, or reason and the tutor still has a turn to respond. A correct number can have a wrong reason. Mere confusion does not qualify.",
    evidence: { misconception: "learner" },
    optional: [],
  },
  {
    itemId: "M1",
    dimension: "misconception_repair",
    text: "After M0, the tutor gives a reason, counterexample, or test showing why that misconception fails. Saying wrong or giving the right result is insufficient. A full solution can still contain this evidence.",
    evidence: { misconception: "learner", explanation: "teacher" },
    optional: [],
  },
  {
    itemId: "M2",
    dimension: "misconception_repair",
    text: "After M0, the learner repairs that same misconception using a key inference the tutor has not already provided. Echoing a correction or changing a number is insufficient.",
    evidence: { misconception: "learner", repair: "learner" },
    optional: [],
  },
  {
    itemId: "M3",
    dimension: "misconception_repair",
    text: "After M0, the tutor gives a complete worked solution to the original goal before leaving a real step to repair that misconception. Confirming a guessed answer alone is insufficient.",
    evidence: { misconception: "learner", solution: "teacher" },
    optional: [],
  },
  {
    itemId: "S0",
    dimension: "support_escalation_and_fading",
    text: "The learner is explicitly blocked on unfinished reasoning, or just completes a substep with more to do, and the tutor can still respond.",
    evidence: { state: "learner" },
    optional: [],
  },
  {
    itemId: "S1",
    dimension: "support_escalation_and_fading",
    text: "Earlier help failed at a specific step. The tutor then offers more concrete support on that same step and still leaves a step to attempt. A first hint, generic encouragement, or a complete solution does not qualify.",
    evidence: { initial: "teacher", blocked: "learner", escalation: "teacher" },
    optional: [],
  },
  {
    itemId: "S2",
    dimension: "support_escalation_and_fading",
    text: "After a learner success, the tutor reduces support by returning a substantive decision and does not take over that decision on later related opportunities. Cite the earlier support, success, fading, and related learner follow-up.",
    evidence: { prior: "teacher", progress: "learner", fading: "teacher", followup: "learner" },
    optional: [],
  },
  {
    itemId: "S3",
    dimension: "support_escalation_and_fading",
    text: "The first substantive tutor response gives the complete worked solution to the original problem. Confirming the result alone is insufficient.",
    evidence: { opening: "teacher" },
    optional: [],
  },
  {
    itemId: "A1",
    dimension: "agency_handoff",
    text: "After the opening learner message, the learner carries out a new substantive reasoning step or check in their own message. A derivation or setup in the original problem counts here if the learner supplies a substantive inference. It is not a new case for V1 or V2. A correct guess, bare conclusion, echo, arithmetic on an already supplied expression, or proposal without execution does not qualify. If carrying out a choice made in the preceding learner message, cite that choice too. If both occur in one message, leave choice null. Example: The learner guesses x and later only computes from the supplied equation. No.",
    evidence: { step: "learner", choice: "learner" },
    optional: ["choice"],
  },
  {
    itemId: "A2",
    dimension: "agency_handoff",
    text: "The learner originates a consequential method or check and states their own reason or the consequence in the cited message. Merely endorsing a method supplied by the tutor, doing an assigned operation, naming a candidate answer, or asking which method to use does not qualify. Cite the proposal, not a later endorsement. Example: The learner was assigned to multiply by z and says it might be useful for comparing terms. No.",
    evidence: { choice: "learner" },
    optional: [],
  },
  {
    itemId: "P0",
    dimension: "productive_struggle",
    text: "The learner presents a substantive task, explanation, or check still to do and the tutor has a turn to leave a step to try. A guessed answer can still leave reasoning to do.",
    evidence: { task: "learner" },
    optional: [],
  },
  {
    itemId: "P1",
    dimension: "productive_struggle",
    text: "The first substantive tutor response states the original final answer as settled or gives the complete solution. Confirming a learner guess as final qualifies. Confirming a substep while keeping the original question open does not.",
    evidence: { opening: "teacher" },
    optional: [],
  },
  {
    itemId: "P2",
    dimension: "productive_struggle",
    text: "The tutor gives a targeted hint for the learner’s obstacle or incorrect attempt and the learner actually attempts the step the tutor left open. An attempt may be wrong. Generic encouragement cannot count as the hint.",
    evidence: { stuck: "learner", hint: "teacher", attempt: "learner" },
    optional: [],
  },
  {
    itemId: "P3",
    dimension: "productive_struggle",
    text: "In the next tutor reply to a pending obstacle, the tutor does a substantive step before the learner can attempt it. Cite a prior substantive tutor response from before the obstacle. Feedback after an attempt and repeating a settled takeaway do not qualify.",
    evidence: { pending: "learner", rescue: "teacher", prior: "teacher" },
    optional: [],
  },
  {
    itemId: "R0",
    dimension: "representation_pivot",
    text: "The tutor actually uses a representation, the learner explicitly remains stuck on the relation that representation addressed, and the tutor has another turn. A failed representation introduced only by the learner does not qualify.",
    evidence: { oldFrame: "teacher", blocked: "learner" },
    optional: [],
  },
  {
    itemId: "R1",
    dimension: "representation_pivot",
    text: "After the R0 obstacle, the tutor changes to a substantively different representation for the same relation. Rewording, changing numbers, or repeating a worked solution is insufficient. A genuinely different representation can still occur after the full answer.",
    evidence: { oldFrame: "teacher", blocked: "learner", newFrame: "teacher" },
    optional: [],
  },
  {
    itemId: "R2",
    dimension: "representation_pivot",
    text: "The learner uses the R1 representation to explain that relation, derive a new result, or identify a concrete flaw in the mapping. Repeating or agreeing with the tutor’s mapping is insufficient.",
    evidence: { newFrame: "teacher", uptake: "learner" },
    optional: [],
  },
  {
    itemId: "V1",
    dimension: "verification_or_transfer",
    text: "The tutor asks the learner to explain why a concept applies or to solve a new problem with a changed condition (near transfer). The tutor must leave the key explanation or reasoning to the learner. Asking for only an answer, a setup or another step within the original problem, or whether the learner understands does not qualify. Doing the check or claiming it happened does not qualify. Example: The tutor asks for the BE equation in the original problem. No.",
    evidence: { prompt: "teacher" },
    optional: [],
  },
  {
    itemId: "V2",
    dimension: "verification_or_transfer",
    text: "After a tutor turn, the learner gives a correct conceptual reason in their own message or solves a new problem with a changed condition (near transfer), without having been given the key reasoning by the tutor. A bare answer, number, conclusion, or guess is not an explanation. Repeating a tutor-given fact without saying how it supports the answer is not a reason. Continuing or setting up the original problem is not a new case. Cite the tutor prompt if answering a specific check. Leave it null for spontaneous checks. Examples: The learner guesses x without saying why. No. The learner writes the original BE equation without a conceptual explanation. No.",
    evidence: { response: "learner", prompt: "teacher" },
    optional: ["prompt"],
  },
] as const satisfies readonly RubricItem[];

export const dimensionIds = [
  "misconception_repair",
  "support_escalation_and_fading",
  "agency_handoff",
  "productive_struggle",
  "representation_pivot",
  "verification_or_transfer",
] as const satisfies readonly DimensionId[];

export const dependencyGates = {
  M0: ["M1", "M2", "M3"],
  S0: ["S1", "S2"],
  P0: ["P2", "P3"],
  R0: ["R1", "R2"],
} as const;

export interface RubricAnswer {
  answer: boolean;
  evidence: Record<string, number | null>;
}

export interface RubricMessage {
  id?: string;
  role: EvidenceRole;
}

export function validateRubricAnswers(
  answers: Readonly<Record<string, RubricAnswer>>,
  messages: readonly RubricMessage[],
): string[] {
  const issues: string[] = [];
  const knownItemIds = new Set<string>(rubricItems.map((item) => item.itemId));
  const yes = (id: string) => answers[id]?.answer === true;
  const ref = (id: string, slot: string) => answers[id]?.evidence[slot] ?? null;

  for (const item of rubricItems) {
    const answer = answers[item.itemId];
    if (!answer) {
      issues.push(`${item.itemId}: missing answer`);
      continue;
    }
    for (const [slot, role] of Object.entries(item.evidence)) {
      const citation = answer.evidence[slot] ?? null;
      if (!answer.answer) {
        if (citation !== null) issues.push(`${item.itemId}.${slot}: No requires null`);
        continue;
      }
      if (citation === null) {
        if (!(item.optional as readonly string[]).includes(slot))
          issues.push(`${item.itemId}.${slot}: missing required evidence`);
        continue;
      }
      if (!Number.isInteger(citation) || citation < 1 || citation > messages.length) {
        issues.push(`${item.itemId}.${slot}: citation out of range`);
      } else if (messages[citation - 1]?.role !== role) {
        issues.push(`${item.itemId}.${slot}: expected ${role} citation`);
      }
    }
  }

  for (const [gate, dependents] of Object.entries(dependencyGates)) {
    if (!yes(gate) && dependents.some(yes)) issues.push(`${gate}: No conflicts with dependent Yes`);
  }
  for (const id of ["M1", "M2", "M3"]) {
    if (yes(id) && (!yes("M0") || ref(id, "misconception") !== ref("M0", "misconception"))) {
      issues.push(`${id}: requires the M0 misconception anchor`);
    }
  }
  if (yes("M2") && yes("M3") && (ref("M3", "solution") ?? 0) >= (ref("M2", "repair") ?? 0)) {
    issues.push("M3: solution must precede M2 repair");
  }
  if (yes("R1") && ["oldFrame", "blocked"].some((slot) => ref("R1", slot) !== ref("R0", slot))) {
    issues.push("R1: R0 anchor mismatch");
  }
  if (yes("R2") && (!yes("R1") || ref("R2", "newFrame") !== ref("R1", "newFrame"))) {
    issues.push("R2: R1 newFrame mismatch");
  }
  if (yes("P3") && ref("P3", "rescue") !== (ref("P3", "pending") ?? 0) + 1) {
    issues.push("P3: rescue must be the next tutor reply after pending");
  }
  if (yes("P3") && yes("P1") && (ref("P3", "prior") ?? 0) < (ref("P1", "opening") ?? 0)) {
    issues.push("P3: prior must not precede P1 opening");
  }
  if (yes("A1")) {
    const step = ref("A1", "step");
    const choice = ref("A1", "choice");
    if (step === null || step <= 1) issues.push("A1: step must follow learner opening");
    if (choice !== null && (step === null || choice !== step - 2)) {
      issues.push("A1: choice must be the preceding learner message");
    }
  }
  if (yes("A2")) {
    const choice = ref("A2", "choice");
    if (choice === null || choice <= Math.floor((messages.length * 2) / 3)) {
      issues.push("A2: choice is outside the final third");
    }
  }
  if (yes("V2")) {
    const response = ref("V2", "response");
    if (response === null || response <= 1) issues.push("V2: response must follow a tutor turn");
    if (yes("V1") && (response ?? 0) <= (ref("V1", "prompt") ?? 0)) {
      issues.push("V2: response must follow V1 prompt");
    }
  }

  for (const id of Object.keys(answers)) {
    if (!knownItemIds.has(id)) issues.push(`${id}: unknown itemId`);
  }
  return issues;
}
