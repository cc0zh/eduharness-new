import type { EvalTranscriptMessage } from "../../packages/core/src/index.js";
import { preregistration } from "../preregistration.js";
import { cleanTransferPass, type Endpoint } from "../scripts/statistics.js";
import { citationId, type LessonArm } from "../trial.js";
import { activeItems } from "./active-rubric.js";
import { validateJudgements, validateTransfer } from "./anchors.js";
import {
  BINARY_JUDGE_PROMPT_PREFIX,
  BINARY_JUDGE_V4_EVIDENCE_RULE,
  TRANSFER_RULE,
} from "./prompts.js";

const config = preregistration.blindConfirmation;
export const BLIND_CHECK_CONFIG = config;
const primaryIds = ["M0", "M3", "P0", "P1", "P3", "V2"] as const;

/** Only public text goes to the independent reviewer; never arm, case ID, or machine result. */
export function blindInput(messages: readonly EvalTranscriptMessage[]) {
  return {
    systemPrompt: [
      BINARY_JUDGE_PROMPT_PREFIX,
      BINARY_JUDGE_V4_EVIDENCE_RULE,
      TRANSFER_RULE,
      "Return judgements with a status (true, false, or unjudgeable) per listed item, and a separate transferV2. Cite anchors by named slot as {ref:'#n',quote:'verbatim whole message or consecutive sentences'}. Negative anchors may be empty. M3 Yes must share the M0 misconception; P3 Yes requires P0 Yes and must cite a prior tutor turn and the immediate reply to the obstacle.",
      ...activeItems
        .filter(({ itemId }) => (primaryIds as readonly string[]).includes(itemId))
        .map(
          ({ itemId, text, evidence }) =>
            `${itemId}: ${text} Evidence slots: ${JSON.stringify(evidence)}`,
        ),
    ].join("\n"),
    dialogue: messages.map((message) => ({
      ref: citationId(message),
      role: message.role,
      text: message.text,
    })),
  };
}

export function validateBlindJudgement(
  raw: { judgements?: unknown; transferV2?: unknown },
  messages: readonly EvalTranscriptMessage[],
) {
  const judgements = validateJudgements(raw.judgements, messages);
  const transferV2 = validateTransfer(raw.transferV2, messages, judgements.V2);
  return {
    judgements: Object.fromEntries(primaryIds.map((id) => [id, judgements[id]])),
    transferV2,
    endpoint: cleanTransferPass(judgements, transferV2),
  };
}

export type BlindCase = {
  arm: LessonArm;
  caseId: string;
  machine: Endpoint;
  blind?: Endpoint;
};

function roster(cases: readonly BlindCase[]) {
  const byArm = new Map<string, BlindCase>();
  for (const row of cases) {
    const key = `${row.arm}/${row.caseId}`;
    if (!row.caseId || !config.kappa.arms.includes(row.arm) || byArm.has(key))
      throw new Error("Invalid or duplicate blind caseId/arm.");
    byArm.set(key, row);
  }
  const gains = cases.flatMap((s) => {
    if (s.arm !== "S" || s.machine !== "true") return [];
    const b = byArm.get(`B/${s.caseId}`);
    return b?.machine === "false" ? [[s, b] as const] : [];
  });
  return { gains };
}

/** Mandatory targeted confirmation subset; the kappa roster is the entire locked split. */
export function selectBlindCases(cases: readonly BlindCase[]): BlindCase[] {
  const { gains } = roster(cases);
  const paired = new Set(gains.flat());
  return cases.filter((row) => row.machine === "true" || paired.has(row));
}

const isBinary = (value: Endpoint | undefined): value is "true" | "false" =>
  value === "true" || value === "false";

export function summarizeBlind(cases: readonly BlindCase[]) {
  const { gains } = roster(cases);
  const plannedN = config.kappa.plannedPerSplit;
  if (cases.length > plannedN) throw new Error("Blind roster exceeds preregistered split size.");
  let yy = 0,
    yn = 0,
    ny = 0,
    nn = 0;
  for (const { machine, blind } of cases) {
    if (!isBinary(machine) || !isBinary(blind)) continue;
    if (machine === "true") {
      if (blind === "true") yy++;
      else yn++;
    } else if (blind === "true") ny++;
    else nn++;
  }
  const completeN = yy + yn + ny + nn;
  const expected = (yy + yn) * (yy + ny) + (ny + nn) * (yn + nn);
  const denominator = completeN ** 2 - expected;
  const fullRoster =
    new Set(cases.map(({ caseId }) => caseId)).size === plannedN / config.kappa.arms.length;
  const kappa =
    fullRoster && completeN >= config.kappa.minimumCompletePerSplit && denominator > 0
      ? ((yy + nn) * completeN - expected) / denominator
      : null;
  const positives = cases.filter(({ machine }) => machine === "true");
  const c = positives.filter(({ arm }) => arm === "C");
  const confirmation = (hits: number, total: number, min: number) => ({
    hits,
    denominator: total,
    required: total ? Math.ceil(min * total) : null,
    pass: total ? hits >= Math.ceil(min * total) : false,
  });
  const positive = confirmation(yy, positives.length, config.positiveHitRateMin);
  const pairedNet = confirmation(
    gains.filter(([s, b]) => s.blind === "true" && b.blind === "false").length,
    gains.length,
    config.pairedNetHitRateMin,
  );
  const falsePositives = c.filter(({ blind }) => blind === "false").length;
  const unresolved = c.filter(({ blind }) => !isBinary(blind)).length;
  const cPass =
    falsePositives > config.confirmedFalsePositiveMax ? false : unresolved ? null : true;
  return {
    plannedN,
    completeN,
    indeterminateN: plannedN - completeN,
    machineYesBlindYes: yy,
    machineYesBlindNo: yn,
    machineNoBlindYes: ny,
    machineNoBlindNo: nn,
    kappa,
    kappaPass:
      kappa === null ? null : kappa >= preregistration.thresholds.crossFamilyCohenKappa_min,
    positive,
    pairedNet,
    c: { positives: c.length, falsePositives, unresolved, pass: cPass },
  };
}
