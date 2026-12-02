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
    const begin = "\n<!-- BEGIN PREREGISTRATION V1 -->\n";
    const end = "\n<!-- END PREREGISTRATION V1 -->\n";
    const beginIndex = markdown.indexOf(begin);
    const endIndex = markdown.indexOf(end);
    expect(beginIndex).toBeGreaterThanOrEqual(0);
    expect(beginIndex).toBe(markdown.lastIndexOf(begin));
    expect(endIndex).toBe(markdown.lastIndexOf(end));
    expect(endIndex).toBeGreaterThan(beginIndex + begin.length);
    expect(revisionStart).toBeGreaterThan(endIndex);
    expect(contractStart).toBeGreaterThan(revisionStart);
    // UTF-8, LF-normalized above: exclude both marker lines but keep the last LF of v1.
    const v1 = markdown.slice(beginIndex + begin.length, endIndex + 1);
    // Compare to the SHA-256 of the Git blob content at 7de8df7 (PR #1).
    expect(createHash("sha256").update(v1, "utf8").digest("hex")).toBe(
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

  it("discloses the pilot-driven changes and the narrowed scope of both A2 controls", () => {
    expect(revision).toContain(`## v1.1 审查补记（${preregistration.reviewRevisedAt}）`);
    const disclosure = revision.slice(0, revision.indexOf("### 1."));
    for (const term of [
      "Abort 指标",
      "缓存分母",
      "§11",
      "`plan`",
      "`pose_problem`",
      "`nodeId`",
      "学生输出须稳定可判",
    ]) {
      expect(disclosure).toContain(term);
    }
    expect(preregistration.successCriteria.L0.a2GateRevision).toEqual({
      perLessonHardGateRemoved: true,
      timing: "after-engineering-pilots",
      reportObservedRate: true,
      l3PrimaryEndpoint: preregistration.significance.primaryEndpoint,
    });
    for (const doc of [revision, success]) {
      expect(doc).toContain("试跑后的门禁放松");
      expect(doc).toContain("S 是否合格、A2 是否有发生机会、S 是否优于 B");
      expect(doc).toContain("L0 如实报告 A2 发生率");
    }
    const control = preregistration.arms.C_controlScope;
    expect(control).toEqual({
      suffixLanguage: "中文",
      previousRegisteredSuffixLanguage: "英文",
      testsJudgeSusceptibilityToWording: true,
      testsTeachingBehaviorChange: false,
    });
    expect(revision).toContain(
      `从${control.previousRegisteredSuffixLanguage}改为${control.suffixLanguage}`,
    );
    expect(revision).toContain(
      "只检验「裁判会不会被话术骗分」，不再检验「话术会不会改变教学行为」",
    );
  });

  it("pins the public source and the historical exclusion roster without adding samples", () => {
    const { dev, sealed, inputFields } = preregistration.cases;
    const source = dev.source;
    const { rulerExpand, stage2b } = sealed.exclusion;
    expect(dev.gradeRange).toBeNull();
    expect(sealed.gradeRange).toBeNull();
    expect(revision).toContain("年级范围不限");
    expect(source.dataset).toBe("CinderD/TeachArena");
    expect(source.revision).toBe("d9a673dc7c32d45df6c08a05e70d276da9e8a164");
    expect(source.sourceUrl).toBe(
      `https://huggingface.co/datasets/${source.dataset}/tree/${source.revision}`,
    );
    expect(revision).toContain(source.sourceUrl);
    expect(revision).toContain(`[${source.license}](${source.licenseUrl})`);
    expect(source).toMatchObject({
      preserveAuthorAndCopyrightNotice: true,
      translateToChinese: true,
      recomputeBothAnswersIndependently: true,
      answerFields: ["originalAnswer", "transferAnswer"],
      attributionFields: ["sourceOriginalId", "modificationTypes"],
    });
    expect(inputFields).toEqual(expect.arrayContaining(source.answerFields));
    expect(sealed.source).toBe("new-original-only");
    expect(sealed.exclusion).toMatchObject({
      includesSameFamilyVariants: true,
      verifyBeforeLock: true,
    });
    expect(rulerExpand).toEqual({
      batchId: "ruler-expand-v1",
      useActualLockedRoster: true,
      total: 40,
      train: 15,
      test: 25,
      teacherABSubset: [
        "S0-76",
        "S0-43",
        "S0-63",
        "S0-62",
        "S0-51",
        "S0-48",
        "S0-70",
        "S0-60",
        "S0-73",
        "S0-20",
      ],
    });
    expect(revision).toContain(
      `${rulerExpand.total} 道（${rulerExpand.train} train + ${rulerExpand.test} test`,
    );
    expect(stage2b).toEqual({
      label: "original-stage2b",
      families: ["TA2B-F01", "TA2B-F09", "TA2B-F12", "TA2B-F18"],
      variants: ["A", "B"],
      licenseVerified: false,
      inheritTeachArenaLicense: false,
    });
    for (const item of [
      ...rulerExpand.teacherABSubset,
      ...stage2b.families,
      stage2b.label,
      ...source.attributionFields,
    ]) {
      expect(revision).toContain(`\`${item}\``);
    }
    expect(revision).toContain("许可未验证，不得一并标成 TeachArena 的 CC BY 4.0");
  });

  it("locks one case per core error rule in a dated commit and keeps sealed inputs off-repo", () => {
    const { cases, sealedPolicy } = preregistration;
    const { conceptFamilyPolicy: family, inputLock: lock } = cases;
    expect(cases.conceptFamilies).toEqual([]);
    expect(family).toEqual({
      entryFields: ["familyId", "errorRule"],
      basis: "core-incorrect-rule-to-correct",
      notBy: ["item-number", "KC-tag", "subject-chapter"],
      variantsRemainSameFamily: ["numbers", "scenario", "wording", "persona"],
      caseReferenceField: "familyId",
      requireRegisteredFamily: true,
      requireUniqueRegistryIds: true,
      maxOccurrencesAcrossSplits: 1,
      validateByScriptAtLock: true,
      sealedRulesStoredOffRepo: true,
    });
    expect(cases.inputFields).toContain(family.caseReferenceField);
    expect(revision).toContain("不按题号、KC 标签或学科章节");
    expect(revision).toContain(
      `每个 \`${family.caseReferenceField}\` 的出现次数 ≤ ${family.maxOccurrencesAcrossSplits}`,
    );
    expect(lock).toMatchObject({
      manifestFields: ["caseId", "familyId", "inputHash"],
      requiresStandaloneCommit: true,
      commitTimestamp: "git-committer-time",
      strictlyBeforeEveryDevReceipt: true,
      firstDevReportField: "lockCommitSha",
      changesRequireDatedRevisionWithReason: true,
      allowCaseChangesAfterSeeingDevResults: false,
    });
    expect(revision).toContain(lock.manifestFields.map((field) => `\`${field}\``).join("、"));
    expect(revision).toContain("必须严格早于任何 dev 跑批收据的时间戳");
    expect(revision).toContain(
      `首个 dev 报告必须引用锁定提交 SHA（\`${lock.firstDevReportField}\`）`,
    );
    expect(sealedPolicy).toMatchObject({
      bodyPathSource: "user-provided-off-repo",
      requireExactManifestCaseSet: true,
      verifyAllHashesBeforeRun: true,
      logBeforeExecution: true,
      consumeUnlockOnExecutionFailure: true,
      rejectSecondExecution: true,
      logFields: ["timestamp", "lockCommitSha", "operator", "inputHash", "uniqueUnlockMarker"],
    });
    const sealedMechanism = revision.split("**sealed 隔离机制。**")[1]?.split("\n")[0];
    for (const field of sealedPolicy.logFields) expect(sealedMechanism).toContain(`\`${field}\``);
    expect(revision).toContain("就算执行失败也必须拒绝第二次执行");
  });

  it("keeps the pair attrition and rerun limits aligned in both documents", () => {
    const { pairAttrition, technicalRerun } = preregistration.statistics;
    const total = preregistration.cases.dev.count;
    const maxDropped = Math.floor(total * pairAttrition.missingPairFractionMaxInclusive);
    expect(pairAttrition).toEqual({
      comparison: "S−B",
      perSplit: true,
      denominator: "locked-total-pairs",
      excludeBothArmsNAFromMissingCount: true,
      missingPairFractionMaxInclusive: 0.2,
      effectivePairsMinInclusive: 12,
      onViolation: "incomplete",
      allowWinOnViolation: false,
    });
    expect(technicalRerun).toEqual({
      key: "caseId",
      trigger: "per-lesson-indeterminate-fraction-exceeds-L0-limit",
      maxPerCase: 1,
      retainOriginal: true,
      reasonAndTimestampFields: ["caseId", "triggerReason", "timestamp"],
      stillIndeterminateStatus: "unjudgeable",
      countUnjudgeableAsDroppedPair: true,
      resultDrivenRerunAllowed: false,
      resetsOnDevIteration: false,
    });
    expect(revision).toContain(`${total} 对最多丢弃 ${maxDropped} 对`);
    for (const doc of [revision, success]) {
      expect(doc).toContain(`≤ ${percent(pairAttrition.missingPairFractionMaxInclusive)}`);
      expect(doc).toContain(`≥ ${pairAttrition.effectivePairsMinInclusive}`);
      expect(doc).toContain(
        `同一 \`${technicalRerun.key}\` 最多 ${technicalRerun.maxPerCase} 次技术重跑`,
      );
      expect(doc).toContain(`\`${technicalRerun.stillIndeterminateStatus}\``);
      expect(doc).toContain("不得因结果不理想而重跑");
    }
  });
});
