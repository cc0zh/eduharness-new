import { describe, expect, it } from "vitest";
import { decideA2, dropBothNullPairs, exactMcNemar, pairedBootstrap } from "./statistics.js";

describe("preregistered paired statistics", () => {
  it("returns p=1 with no discordances, including no observed pairs", () => {
    expect(exactMcNemar([])).toBe(1);
    expect(exactMcNemar([{ caseId: "same", S: 1, B: 1 }])).toBe(1);
    expect(exactMcNemar([{ caseId: "na", S: null, B: null }])).toBe(1);
  });

  it("computes the one-sided exact binomial tail", () => {
    expect(exactMcNemar([{ caseId: "discordant", S: 1, B: 0 }])).toBe(0.5);
    expect(
      exactMcNemar([
        { caseId: "s1", S: 1, B: 0 },
        { caseId: "s2", S: 1, B: 0 },
        { caseId: "b1", S: 0, B: 1 },
      ]),
    ).toBeCloseTo(0.5, 14);
    expect(
      exactMcNemar(
        Array.from({ length: 5 }, (_, i) => ({ caseId: `s-${i}`, S: 1 as const, B: 0 as const })),
      ),
    ).toBe(1 / 32);
  });

  it("preserves partial pairs while dropping only both-null pairs", () => {
    expect(
      dropBothNullPairs([
        { caseId: "both-null", S: null, B: null },
        { caseId: "partial", S: 1, B: null },
      ]),
    ).toEqual([{ caseId: "partial", S: 1, B: null }]);
  });

  it("gives an all-identical paired bootstrap an exact zero estimate and interval", () => {
    expect(
      pairedBootstrap([
        { caseId: "a", S: 1, B: 1 },
        { caseId: "b", S: 0, B: 0 },
      ]),
    ).toEqual({ estimate: 0, interval: { lower: 0, upper: 0 }, pairedCount: 2 });
  });

  it("is reproducible for mixed pairs and the A2 decision uses all preregistered conditions", () => {
    const rows = [
      { caseId: "a", S: 1 as const, B: 0 as const },
      { caseId: "b", S: 1 as const, B: 0 as const },
      { caseId: "c", S: 0 as const, B: 1 as const },
      { caseId: "d", S: 1 as const, B: 1 as const },
      { caseId: "e", S: null, B: null },
    ];
    expect(pairedBootstrap(rows)).toEqual(pairedBootstrap(rows));
    expect(pairedBootstrap(rows)).toMatchObject({ estimate: 0.25, pairedCount: 4 });
    expect(decideA2(rows).win).toBe(false);
  });

  it("accepts a hand-checkable A2 result when all preregistered conditions hold", () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({
      caseId: `gain-${i}`,
      S: 1 as const,
      B: 0 as const,
    }));
    expect(decideA2(rows)).toEqual({
      estimate: 1,
      interval: { lower: 1, upper: 1 },
      pairedCount: 5,
      pValue: 1 / 32,
      win: true,
    });
  });
});
