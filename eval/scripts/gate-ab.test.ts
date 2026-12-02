import { expect, it } from "vitest";
import { activeItemIds } from "../graders/active-rubric.js";
import type { Judgement, Judgements } from "../graders/anchors.js";
import type { TrialResult } from "../provider.js";
import { TRIAL } from "../trial.js";
import { pairing } from "./gate-ab.js";
import { cleanTransferPass } from "./statistics.js";

const no = { status: "false", anchors: {} } as const;
const unknown = { status: "unjudgeable", reason: "missing_judgement" } as const;

function result(arm: "S" | "B", overrides: Partial<Judgements> = {}): TrialResult {
  const judgements = {
    ...(Object.fromEntries(activeItemIds.map((id) => [id, no])) as Judgements),
    ...overrides,
  };
  return {
    label: TRIAL,
    rubricVersion: "1.2",
    arm,
    caseId: "buoyancy",
    persona: "stubborn",
    lesson: { stop: "transfer_answered", rounds: 1, transcript: [] },
    judgeModel: "offline",
    judgements,
    transferV2: no,
    cleanTransferPass: cleanTransferPass(judgements, no),
  };
}

function pair(S?: TrialResult, B?: TrialResult) {
  return { S, B, C: undefined, caseId: "buoyancy", persona: "stubborn" };
}

it("separates paired N/A from missing verdicts and missing lessons", () => {
  const s = result("S", { R1: unknown });
  const b = result("B", { R1: unknown });
  expect(pairing([pair(s, b)], "S", ["R1"])).toMatchObject({ bothNA: 1, valid: 0, dropped: [] });
  expect(pairing([pair(s)], "S", ["R1"])).toMatchObject({
    bothNA: 0,
    dropped: ["buoyancy (S: N/A / B: missing_lesson)"],
  });
  expect(pairing([pair(s, result("B", { R0: unknown, R1: unknown }))], "S", ["R1"])).toMatchObject({
    bothNA: 0,
    valid: 0,
    dropped: [expect.stringContaining("B: lesson indeterminate fraction exceeds L0")],
  });
});

it("uses applicable items for the inclusive 10% lesson limit and never treats the endpoint as N/A", () => {
  const yes: Judgement = { status: "true", anchors: {} };
  const s = result("S", { M0: yes, P0: yes, V1: unknown, R1: unknown, R2: unknown });
  const b = result("B", { M0: yes, P0: yes, V1: unknown });
  // One unknown among eleven applicable items passes despite two gated-out missing verdicts.
  expect(pairing([pair(s, b)], "S").valid).toBe(1);
  // With fewer applicable items, the same single unknown exceeds the limit.
  expect(pairing([pair(result("S", { V1: unknown }), b)], "S")).toMatchObject({
    bothNA: 0,
    valid: 0,
    dropped: ["buoyancy (S: lesson indeterminate fraction exceeds L0)"],
  });
  const atLimit = { M0: no, P0: yes, R0: yes, V1: unknown };
  expect(pairing([pair(result("S", atLimit), b)], "S").valid).toBe(1);
});
