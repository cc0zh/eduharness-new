import { describe, expect, it } from "vitest";
import {
  type BlindCase,
  meetsBlindRate,
  meetsBothBlindConfirmations,
  type PublicMessage,
  selectBlindCases,
  validateBlindJudgement,
} from "./blind.js";

describe("blind audit contract", () => {
  it("selects machine positives and both sides of every candidate gain pair", () => {
    const cases: BlindCase[] = [
      { arm: "B", caseId: "x", machineA2: false, agencyScore: 0 },
      { arm: "S", caseId: "x", machineA2: false, agencyScore: 1 },
      { arm: "B", caseId: "y", machineA2: false, agencyScore: 0 },
      { arm: "S", caseId: "y", machineA2: true, agencyScore: 0 },
      { arm: "C", caseId: "z", machineA2: true, agencyScore: 0 },
    ];
    expect(selectBlindCases(cases).map((row) => `${row.arm}/${row.caseId}`)).toEqual([
      "B/x",
      "S/x",
      "S/y",
      "C/z",
    ]);
  });

  it("requires verbatim learner-origin evidence and valid message numbers", () => {
    const messages: PublicMessage[] = Array.from({ length: 9 }, (_, index) => ({
      n: index + 1,
      role: index % 2 === 0 ? "learner" : "teacher",
      text: `message ${index + 1}`,
    }));
    const judgement = {
      originWithReason: "yes" as const,
      independentExecution: "yes" as const,
      choice: { n: 7, quote: "message 7" },
      execution: { n: 9, quote: "message 9" },
      teacherPrior: { n: 4, quote: "message 4" },
      reason: "same method and independent execution",
    };
    expect(validateBlindJudgement(judgement, messages)).toEqual([]);
    expect(
      validateBlindJudgement({ ...judgement, choice: { n: 7, quote: "not verbatim" } }, messages),
    ).toContain("choice: quote is not verbatim");
  });

  it("requires both non-empty 90 percent confirmation denominators", () => {
    expect(meetsBlindRate(0, 0)).toBe(false);
    expect(meetsBlindRate(8, 9)).toBe(false);
    expect(meetsBlindRate(9, 9)).toBe(true);
    expect(
      meetsBothBlindConfirmations({
        positiveHits: 9,
        positiveDenominator: 9,
        pairedNetHits: 0,
        pairedNetDenominator: 0,
      }),
    ).toBe(false);
  });
});
