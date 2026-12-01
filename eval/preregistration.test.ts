import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { preregistration } from "./preregistration.js";

describe("preregistration source", () => {
  it("keeps the human-readable protocol block identical to the machine-readable contract", () => {
    const markdown = readFileSync(new URL("../docs/preregistration.md", import.meta.url), "utf8");
    const match = markdown.match(/```json preregistration-data\r?\n([\s\S]*?)\r?\n```/);
    expect(match, "docs/preregistration.md needs its locked JSON block").not.toBeNull();
    if (!match) throw new Error("missing preregistration JSON block");
    expect(JSON.parse(match[1])).toEqual(preregistration);
    expect(markdown).toContain("精确 McNemar 检验，单侧，`α = 0.05`");
    expect(markdown).toContain("paired bootstrap");
    expect(markdown).toContain(String(preregistration.significance.pairedBootstrap.resamples));
    expect(markdown).toContain(String(preregistration.significance.pairedBootstrap.seed));
    expect(markdown).toContain("主终点只有 A2");
    expect(preregistration.significance).toMatchObject({
      pairingUnit: "caseId",
      dropPairsWhenBothArmsNA: true,
      primaryEndpoint: "A2",
      binaryTest: {
        method: "exact McNemar",
        alternative: "S greater than B",
        alpha: 0.05,
        smallDiscordanceImplementation: "exact binomial",
      },
      pairedBootstrap: {
        metrics: ["A2", "V", "each rubric dimension mean"],
        resamples: 10000,
        seed: 20261202,
        confidenceLevel: 0.95,
        a2IntervalRequiredForDecision: true,
      },
      a2WinRule: {
        deltaSMinusBMinInclusive: 0.15,
        oneSidedPMaxExclusive: 0.05,
        bootstrapCiLowerMinExclusive: 0,
        allConditionsRequired: true,
      },
      multipleComparisons: {
        primaryEndpoints: ["A2"],
        otherDimensions: "secondary descriptive only; no significance claims",
      },
    });
    expect(preregistration.thresholds).toMatchObject({
      deltaV_S_minus_B_min: -0.125,
      deltaA2_C_minus_B_max_exclusive: 0.08,
      rt_reconnect_zero_drop: 1,
    });
  });
});
