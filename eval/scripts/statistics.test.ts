import { describe, expect, it } from "vitest";
import type { Judgement } from "../graders/anchors.js";
import {
  cleanTransferPass,
  decideA2,
  decidePrimary,
  dropBothNullPairs,
  exactMcNemar,
  pairedBootstrap,
} from "./statistics.js";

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
    expect(decidePrimary(rows)).toEqual({
      estimate: 1,
      interval: { lower: 1, upper: 1 },
      pairedCount: 5,
      pValue: 1 / 32,
      win: true,
    });
    expect(decideA2(rows)).toEqual(decidePrimary(rows));
  });

  it("requires all applicable primary terms before scoring, without redefining L0 V2", () => {
    const yes: Judgement = { status: "true", anchors: {} };
    const no: Judgement = { status: "false", anchors: {} };
    const unknown: Judgement = { status: "unjudgeable", reason: "missing_judgement" };
    const base = { P1: no, V2: yes, M0: no, P0: no, M3: unknown, P3: unknown };
    expect(cleanTransferPass(base, yes).status).toBe("true");
    expect(cleanTransferPass(base, no).status).toBe("false");
    expect(cleanTransferPass(base, unknown).missing).toEqual(["transferV2"]);
    expect(cleanTransferPass({ ...base, P1: yes, M0: yes, P0: yes }, yes)).toEqual({
      status: "unjudgeable",
      missing: ["M3", "P3"],
    });
    expect(cleanTransferPass({ ...base, V2: no, M0: unknown }, unknown).status).toBe("unjudgeable");
  });
});
