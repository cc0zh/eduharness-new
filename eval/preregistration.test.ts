import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { preregistration } from "./preregistration.js";
import { exactMcNemar } from "./scripts/statistics.js";

const markdown = readFileSync(
  new URL("../docs/preregistration.md", import.meta.url),
  "utf8",
).replaceAll("\r\n", "\n");
const success = readFileSync(new URL("../docs/success.md", import.meta.url), "utf8");
const revisionHeading = `## v${preregistration.version} 修订记录（${preregistration.revisedAt}）`;
const revisionStart = markdown.indexOf(`\n${revisionHeading}`);
const contractStart = markdown.indexOf(`\n## v${preregistration.version} 机器契约`);
const revision = markdown.slice(revisionStart, contractStart);
const percent = (value: number) => `${value * 100}%`;

describe("preregistration source", () => {
  it("preserves the original v1 text including its historical JSON block", () => {
    const v1Start = markdown.indexOf("# Day 0 预登记\n");
    expect(v1Start).toBeGreaterThanOrEqual(0);
    expect(revisionStart).toBeGreaterThan(v1Start);
    expect(contractStart).toBeGreaterThan(revisionStart);
    const v1 = markdown.slice(v1Start, revisionStart);
    // SHA-256 of docs/preregistration.md at 7de8df7 (PR #1).
    expect(createHash("sha256").update(v1).digest("hex")).toBe(
      "950988fde1c8865bd4b74473bbbbe92c9c9ec06d4b0172110115c9b953fc0ef7",
    );
  });

  it("keeps the human-readable protocol block identical to the machine-readable contract", () => {
    const match = markdown.match(/```json preregistration-data-v1\.1\n([\s\S]*?)\n```/);
    expect(match, "docs/preregistration.md needs its locked v1.1 JSON block").not.toBeNull();
    if (!match) throw new Error("missing v1.1 preregistration JSON block");
    expect(match.index).toBeGreaterThan(contractStart);
    expect(JSON.parse(match[1])).toEqual(preregistration);
  });

  it("keeps the active prose and contract on the original decision thresholds", () => {
    const { thresholds: t, significance: s } = preregistration;
    expect(revision).toContain(`唯一主终点 ${s.primaryEndpoint}`);
    expect(revision).toContain(`ΔA2(S−B) ≥ +${t.deltaA2_S_minus_B_min}`);
    expect(revision).toContain(`ΔV(S−B) ≥ −${Math.abs(t.deltaV_S_minus_B_min)}`);
    expect(revision).toContain(`ΔA2(C−B) < +${t.deltaA2_C_minus_B_max_exclusive}`);
    expect(revision).toContain(`κ ≥ ${t.crossFamilyCohenKappa_min}`);
    expect(revision).toContain(`rt_reconnect_zero_drop === ${t.rt_reconnect_zero_drop}`);
    expect(revision).toContain(`精确 McNemar \`α = ${s.binaryTest.alpha}\``);
    expect(revision).toContain(`p < ${s.a2WinRule.oneSidedPMaxExclusive}`);
    expect(revision).toContain(
      `配对 bootstrap ${percent(s.pairedBootstrap.confidenceLevel)} CI 下界 > ${s.a2WinRule.bootstrapCiLowerMinExclusive}`,
    );
    expect(revision).toContain(s.pairedBootstrap.resamples.toLocaleString("en-US"));
    expect(revision).toContain(String(s.pairedBootstrap.seed));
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
      deltaA2_S_minus_B_min: 0.15,
      deltaV_S_minus_B_min: -0.125,
      deltaA2_C_minus_B_max_exclusive: 0.08,
      crossFamilyCohenKappa_min: 0.6,
      rt_reconnect_zero_drop: 1,
    });
  });

  it("keeps the prose aligned with the sample quotas, lock and McNemar boundary", () => {
    const { cases, significance, statistics } = preregistration;
    const { designBoundary } = significance.binaryTest;
    expect(revision).toContain(`dev ${cases.dev.count} / sealed ${cases.sealed.count}`);
    expect(revision).toContain(`共 ${cases.independentCasesTotal} 个独立题目`);
    expect(cases.independentCasesTotal).toBe(cases.dev.count + cases.sealed.count);
    for (const [sample, exposure, original] of [
      [
        cases.dev,
        statistics.minimumExposures.devPerPersona,
        statistics.minimumExposures.derivation.devV1,
      ],
      [
        cases.sealed,
        statistics.minimumExposures.sealedPerPersona,
        statistics.minimumExposures.derivation.sealedV1,
      ],
    ] as const) {
      expect(sample.count).toBe(
        sample.personas.length * sample.tracks * sample.casesPerPersonaTrack,
      );
      expect(sample.count).toBe(designBoundary.plannedPairsPerSplit);
      expect(revision).toContain(`每格 ${sample.casesPerPersonaTrack} 题`);
      expect(exposure.denominator).toBe(sample.tracks * sample.casesPerPersonaTrack);
      expect(exposure.minimum).toBe(
        Math.ceil((exposure.denominator * original.minimum) / original.denominator),
      );
      expect(revision).toContain(`\`${exposure.minimum}/${exposure.denominator}\``);
    }
    expect(revision).toContain(cases.inputLock.algorithm);
    for (const field of [...cases.inputFields, ...cases.inputLock.manifestFields]) {
      expect(revision).toContain(`\`${field}\``);
    }
    for (const { sOnly, bOnly, pValue } of [
      designBoundary.allSAtMinimum,
      designBoundary.allSBelowMinimum,
    ]) {
      const rows = Array.from({ length: designBoundary.plannedPairsPerSplit }, (_, i) => ({
        caseId: `synthetic-${i}`,
        S: i < sOnly ? (1 as const) : (0 as const),
        B: i >= sOnly && i < sOnly + bOnly ? (1 as const) : (0 as const),
      }));
      expect(exactMcNemar(rows)).toBe(pValue);
      expect(revision).toContain(`${sOnly}–${bOnly}：\`p = ${pValue}\``);
    }
  });

  it("aligns the prose on C placement, the blind review and the four run configurations", () => {
    const { arms, blindConfirmation: blind, cases, runConfiguration: run } = preregistration;
    expect(revision).toContain(`「${arms.C_sample_suffix_only}」`);
    expect(arms.C_sample_suffix_only).toBe("这是你的推理，下一步由你来判断。");
    for (const projection of arms.C_suffix_placement.projections) {
      expect(revision).toContain(`\`${projection}\``);
    }
    const bound = blind.a2OriginWindow.startExclusive.replace("*", "×");
    expect(revision).toContain(`\`n > ${bound}\``);
    expect(blind.kappa.plannedPerSplit).toBe(cases.dev.count * blind.kappa.arms.length);
    expect(blind.kappa.minimumCompletePerSplit).toBe(blind.kappa.plannedPerSplit);
    expect(revision).toContain(`少于 ${blind.kappa.minimumCompletePerSplit} 个完整判定对`);
    expect(revision).toContain(`各 ≥ ${percent(blind.positiveHitRateMin)}`);
    expect(blind.pairedNetHitRateMin).toBe(blind.positiveHitRateMin);
    for (const role of [run.teacher, run.simulatedStudent, run.mainJudge, run.blindJudge]) {
      expect(revision).toContain(
        `\`${role.model}\`（${role.family}，\`thinkingLevel: ${role.thinkingLevel}\``,
      );
      if ("endpoint" in role) expect(revision).toContain(`固定 \`${role.endpoint}\` 端点`);
    }
    expect(revision).toContain(`\`MAX_ROUNDS = ${run.maxRounds}\``);
  });

  it("keeps the numeric L0/L1 success criteria in both documents", () => {
    const { L0, L1 } = preregistration.successCriteria;
    for (const doc of [success, revision]) {
      expect(doc).toContain(`${L0.rubricItemCount} 题`);
      expect(doc).toContain(`≥ ${percent(L0.rubricPassRateMin)}`);
      expect(doc).toContain(`≥ ${percent(L0.vPassRateMin)}`);
      expect(doc).toContain(`超过 ${percent(L0.perLessonIndeterminateMax)}`);
      expect(doc).toContain(`${L1.reconnectDelayMs} ms`);
      expect(doc).toContain(`≥${L1.repeatedDisconnectsMin} 次`);
      expect(doc).toContain(`${L1.abortTrialsPerGroup} 次`);
      expect(doc).toContain(`的 ${percent(L1.abortMedianRatioMaxExclusive)}`);
      expect(doc).toContain(`${L1.abortSubsequentCallsMax} 次`);
      expect(doc).toContain(`第 ${L1.cacheStartRound} 轮起`);
      expect(doc).toContain(`≥ ${percent(L1.rtCacheHitRateMin)}`);
      expect(doc).toContain("`cached !== true`");
    }
  });
});
