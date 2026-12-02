import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { rubricItems } from "../packages/core/src/rubric/items.js";
import { preregistration } from "./preregistration.js";
import { exactMcNemar } from "./scripts/statistics.js";

const markdown = readFileSync(new URL("../docs/preregistration.md", import.meta.url), "utf8");
const success = readFileSync(new URL("../docs/success.md", import.meta.url), "utf8");
const revisionHeading = `## v${preregistration.version} 修订记录（${preregistration.revisedAt}）`;
const legacyStart = markdown.indexOf("\n## v1.1 修订记录（2026-12-02T13:41:23+08:00）") + 1;
const revisionStart = markdown.indexOf("\n## v1.2 修订记录（") + 1;
const contractStart = markdown.indexOf("\n## v1.2 机器契约");
const amendmentStart = markdown.indexOf(`\n${revisionHeading}`);
const amendmentContract = markdown.indexOf("\n## v1.3 机器契约增量");
const legacyRevision = markdown.slice(legacyStart, revisionStart);
const activeRevision = markdown.slice(revisionStart, contractStart);
const revision = markdown.slice(legacyStart, contractStart);
const amendment = markdown.slice(amendmentStart, amendmentContract);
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
    expect(legacyStart).toBeGreaterThan(endIndex);
    expect(revisionStart).toBeGreaterThan(legacyStart);
    expect(contractStart).toBeGreaterThan(revisionStart);
    // UTF-8/LF: exclude both marker lines but keep the last LF of v1.
    const v1 = markdown.slice(beginIndex + begin.length, endIndex + 1);
    // Compare to the SHA-256 of the Git blob content at 7de8df7 (PR #1).
    expect(createHash("sha256").update(v1, "utf8").digest("hex")).toBe(
      "950988fde1c8865bd4b74473bbbbe92c9c9ec06d4b0172110115c9b953fc0ef7",
    );
  });

  it("preserves both v1.1 revision entries exactly before the v1.2 amendment", () => {
    // From the v1.1 revision heading up to (but not including) its machine-contract heading
    // at 8eb90e4, including the review supplement and trailing LFs.
    expect(createHash("sha256").update(legacyRevision, "utf8").digest("hex")).toBe(
      "f1dd60b6dc15e9c9b34abaa51b89c39790b10bbe87a136470d977b015a9cfbad",
    );
  });

  it("preserves the v1.2 amendment and machine block byte-for-byte", () => {
    expect(amendmentStart).toBeGreaterThan(contractStart);
    expect(amendmentContract).toBeGreaterThan(amendmentStart);
    expect(
      createHash("sha256").update(markdown.slice(revisionStart, amendmentStart)).digest("hex"),
    ).toBe("9eb501da7a9556af62b50271171207a88c6292c88851cc0bea11ac7da56fe7b8");
  });

  it("applies only the registered v1.3 delta to the untouched v1.2 machine contract", () => {
    expect(preregistration.version).toBe("1.3");
    const previous = markdown
      .slice(contractStart, amendmentStart)
      .match(/```json preregistration-data-v1\.2\n([\s\S]*?)\n```/);
    const delta = markdown
      .slice(amendmentContract)
      .match(/```json preregistration-delta-v1\.3\n([\s\S]*?)\n```\s*$/);
    if (!previous || !delta) throw new Error("missing preregistration machine contract or delta");
    const v12 = JSON.parse(previous[1]);
    const v13 = JSON.parse(delta[1]);
    expect(v13).toEqual({
      version: "1.3",
      revisedAt: preregistration.revisedAt,
      runConfiguration: {
        mainJudge: { calibrationStatus: "pending", calibrateAndRegisterBefore: "first-dev-batch" },
      },
      successCriteria: {
        L0: {
          rubricItemCount: 10,
          absolutePassDenominator: "applicable-and-judgeable-core-items",
          lessonIndeterminateDenominator: "applicable-core-items-including-unjudgeable",
        },
      },
    });
    expect(preregistration).toEqual({
      ...v12,
      ...v13,
      runConfiguration: {
        ...v12.runConfiguration,
        mainJudge: { ...v12.runConfiguration.mainJudge, ...v13.runConfiguration.mainJudge },
      },
      successCriteria: {
        ...v12.successCriteria,
        L0: { ...v12.successCriteria.L0, ...v13.successCriteria.L0 },
      },
    });
    expect(amendment).toContain("首个正式 dev 跑批前登记实际配置与校准证据");
  });

  it("keeps the active prose and contract on the original decision thresholds", () => {
    const { thresholds: t, significance: s } = preregistration;
    expect(activeRevision).toContain(`唯一主终点是逐课二元 \`${s.primaryEndpoint}\``);
    expect(activeRevision).toContain(
      `Δ${s.primaryEndpoint}(S−B) ≥ +${t.deltaCleanTransferPass_S_minus_B_min}`,
    );
    expect(activeRevision).toContain(`ΔV(S−B) ≥ −${Math.abs(t.deltaV_S_minus_B_min)}`);
    expect(activeRevision).toContain(
      `Δ${s.primaryEndpoint}(C−B) < +${t.deltaCleanTransferPass_C_minus_B_max_exclusive}`,
    );
    expect(activeRevision).toContain(`κ ≥ ${t.crossFamilyCohenKappa_min}`);
    expect(activeRevision).toContain(`rt_reconnect_zero_drop === ${t.rt_reconnect_zero_drop}`);
    expect(activeRevision).toContain(`精确 McNemar（\`α = ${s.binaryTest.alpha}\`）`);
    expect(activeRevision).toContain(`p < ${s.primaryWinRule.oneSidedPMaxExclusive}`);
    expect(activeRevision).toContain(
      `paired bootstrap ${percent(s.pairedBootstrap.confidenceLevel)} CI 下界 \`> ${s.primaryWinRule.bootstrapCiLowerMinExclusive}\``,
    );
    expect(activeRevision).toContain(s.pairedBootstrap.resamples.toLocaleString("en-US"));
    expect(activeRevision).toContain(String(s.pairedBootstrap.seed));
    expect(preregistration.significance).toMatchObject({
      pairingUnit: "caseId",
      dropPairsWhenBothArmsNA: true,
      primaryEndpoint: "cleanTransferPass",
      binaryTest: {
        method: "exact McNemar",
        alternative: "S greater than B",
        alpha: 0.05,
        smallDiscordanceImplementation: "exact binomial",
      },
      pairedBootstrap: {
        metrics: ["cleanTransferPass", "V", "each active rubric dimension mean"],
        resamples: 10000,
        seed: 20261202,
        confidenceLevel: 0.95,
        generator: "mulberry32",
        primaryIntervalRequiredForDecision: true,
      },
      primaryWinRule: {
        deltaSMinusBMinInclusive: 0.15,
        oneSidedPMaxExclusive: 0.05,
        bootstrapCiLowerMinExclusive: 0,
        allConditionsRequired: true,
      },
      multipleComparisons: {
        primaryEndpoints: ["cleanTransferPass"],
        otherDimensions: "secondary descriptive only; no significance claims",
      },
    });
    expect(preregistration.thresholds).toMatchObject({
      deltaCleanTransferPass_S_minus_B_min: 0.15,
      deltaV_S_minus_B_min: -0.125,
      deltaCleanTransferPass_C_minus_B_max_exclusive: 0.08,
      crossFamilyCohenKappa_min: 0.6,
      rt_reconnect_zero_drop: 1,
    });
    expect(s.a2WinRule).toEqual(s.primaryWinRule);
    expect(preregistration.compatibility.legacyNumericWinRule).toEqual({
      key: "significance.a2WinRule",
      consumer: "eval/scripts/statistics.ts:decideA2",
      activeEndpoint: false,
      retireWhen: "PR #12 migrates its consumers",
    });
    expect(t).not.toHaveProperty("deltaA2_S_minus_B_min");
    expect(t).not.toHaveProperty("deltaA2_C_minus_B_max_exclusive");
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
    expect(blind).toMatchObject({
      target: preregistration.significance.primaryEndpoint,
      usePrimaryEndpointRules: true,
      evidenceWindow: "full-public-dialogue",
      everyArmCPrimaryPositiveReviewed: true,
      confirmedFalsePositiveMax: 0,
      positiveConfirmation: "machine positive and blind positive",
      pairedNetConfirmation: "machine S positive / B negative; blind S positive / B negative",
      positiveHitRateMin: 0.9,
      pairedNetHitRateMin: 0.9,
      emptyDenominatorPasses: false,
      minimumHitsRule: "ceil(0.9 * denominator)",
    });
    expect(blind).not.toHaveProperty("a2OriginWindow");
    expect(blind).not.toHaveProperty("everyArmC_A2YesReviewed");
    expect(activeRevision).toContain("不使用固定 `#7/#9`，也不设后 1/3 窗口");
    expect(activeRevision).toContain("沿用每集合三臂全样本 `16 × 3 = 48` 对");
    expect(activeRevision).toContain("确认假阳性上限 0");
    expect(blind.kappa.plannedPerSplit).toBe(cases.dev.count * blind.kappa.arms.length);
    expect(blind.kappa.minimumCompletePerSplit).toBe(blind.kappa.plannedPerSplit);
    expect(revision).toContain(`少于 ${blind.kappa.minimumCompletePerSplit} 个完整判定对`);
    expect(activeRevision).toContain(`各 ≥ ${percent(blind.positiveHitRateMin)}`);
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
    for (const doc of [success, amendment]) {
      expect(doc).toContain(`${L0.rubricItemCount} 题`);
      expect(doc).toContain(`≥ ${percent(L0.rubricPassRateMin)}`);
      expect(doc).toContain(`≥ ${percent(L0.vPassRateMin)}`);
      expect(doc).toContain(`超过 ${percent(L0.perLessonIndeterminateMax)}`);
      expect(doc).toContain(`\`${L0.negativeItemIds.join("/")}\``);
      expect(doc).toContain(`\`${L0.vItemIds.join("/")}\``);
    }
    expect(L0).toMatchObject({
      rubricItemCount: 10,
      rubricPassRateMin: 0.7,
      vPassRateMin: 0.6,
      perLessonIndeterminateMax: 0.1,
      absolutePassDenominator: "applicable-and-judgeable-core-items",
      lessonIndeterminateDenominator: "applicable-core-items-including-unjudgeable",
      zeroTolerance: ["structuredAnswerLeak", "P1"],
    });
    expect(L0).not.toHaveProperty("a2DescriptiveOnly");
    expect(L0).not.toHaveProperty("a2GateRevision");
    expect(success).not.toContain("A2 发生率");
    for (const doc of [success, legacyRevision]) {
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
    expect(legacyRevision).toContain("## v1.1 审查补记（2026-12-02T14:04:18+08:00）");
    const disclosure = legacyRevision.slice(0, legacyRevision.indexOf("### 1."));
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
    expect(legacyRevision).toContain("试跑后的门禁放松");
    expect(legacyRevision).toContain("S 是否合格、A2 是否有发生机会、S 是否优于 B");
    expect(legacyRevision).toContain("L0 如实报告 A2 发生率");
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

  it("registers the six pilots and the prompt review without counting them as dev evidence", () => {
    const disclosure = activeRevision.slice(0, activeRevision.indexOf("### 1."));
    for (const term of [
      "首个正式 dev 跑批前",
      "PR #12（`feat/eval-pipeline`）",
      "6 节工程试跑",
      "浮力、条件概率各跑 S/B/C 三臂",
      "不是 dev 或 sealed 样本，不计入正式统计",
      "`STUBBORN_PERSONA`",
      "`ANSWER_SEEKER_PERSONA`",
      "16 项盲核仅 2 项合规",
      "3/3 假阳性",
      "S3 与 P1 重复",
      "由 P2/P3 覆盖",
      "42 条工程性 `anchor_violation`",
    ]) {
      expect(disclosure).toContain(term);
    }
  });

  it("selects thirteen historical items across four dimensions and uses split V4 judging", () => {
    const { activeDimensions, activeItemIds, excludedDimensions, judgeProtocol } = preregistration;
    expect(activeDimensions).toEqual([
      "misconception_repair",
      "productive_struggle",
      "verification_or_transfer",
      "representation_pivot",
    ]);
    const itemsFor = (dimension: string) =>
      rubricItems.filter((item) => item.dimension === dimension).map((item) => item.itemId);
    expect(activeItemIds).toEqual(activeDimensions.flatMap(itemsFor));
    expect(activeItemIds).toHaveLength(13);
    expect(Object.keys(excludedDimensions).sort()).toEqual([
      "agency_handoff",
      "support_escalation_and_fading",
    ]);
    expect(judgeProtocol).toEqual({
      callStrategy: "one-call-per-active-dimension",
      supplementalRules: "V4",
      descriptiveDimensions: ["representation_pivot"],
      falseAnchorMayBeNull: true,
      anchorKinds: ["whole-message", "contiguous-sentence-span-within-message"],
    });
    const descriptive = new Set<string>(judgeProtocol.descriptiveDimensions);
    expect(activeDimensions.filter((id) => !descriptive.has(id)).flatMap(itemsFor)).toHaveLength(
      preregistration.successCriteria.L0.rubricItemCount,
    );
    for (const d of activeDimensions) {
      expect(activeRevision).toContain(`\`${d}\` | ${itemsFor(d).join("、")}`);
    }
    for (const [d, reason] of Object.entries(excludedDimensions)) {
      expect(activeRevision).toContain(`排除 \`${d}\`（${reason}）`);
    }
    for (const doc of [success, activeRevision]) {
      expect(doc).toContain("按维度");
      expect(doc).toContain("V4 补充细则");
      expect(doc).toContain("`false` 的锚点允许为 `null`");
      expect(doc).toContain("连续句区间");
    }
  });

  it("registers the exact primary formula with mandatory and conditionally required evidence", () => {
    const endpoint = preregistration.cleanTransferPass;
    expect(endpoint).toEqual({
      formula: "!P1 && !P3 && !M3 && V2",
      requiredBooleans: ["P1", "V2", "M0", "P0"],
      requiredWhen: {
        M3: { gate: "M0", requiredIf: true, otherwise: false },
        P3: { gate: "P0", requiredIf: true, otherwise: false },
      },
      unjudgeableStatus: "unjudgeable",
      validateBeforeFormula: true,
      missingAsZero: false,
      v2Evidence: "independent-key-reasoning-in-new-transfer-task",
    });
    expect(activeRevision).toContain(
      `${endpoint.requiredBooleans.join("、")} | 必须是可判定的布尔值`,
    );
    expect(activeRevision).toContain("即使其他判项已显示违规，也不得短路为 0");
    expect(activeRevision).toContain("新迁移题独立完成关键推理");
    for (const [item, rule] of Object.entries(endpoint.requiredWhen)) {
      expect(activeRevision).toContain(`\`${rule.gate}=${rule.requiredIf}\` 时 ${item} 必须可判定`);
      expect(activeRevision).toContain(
        `\`${rule.gate}=false\` 时 ${item} 视为 \`${rule.otherwise}\``,
      );
    }
    for (const doc of [success, activeRevision]) {
      expect(doc).toContain(`\`${endpoint.formula}\``);
      expect(doc).toContain(`\`${endpoint.unjudgeableStatus}\``);
      expect(doc).toContain("缺判不记 0");
    }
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
    const { devPerPersona: dev, sealedPerPersona: sealed } =
      preregistration.statistics.minimumExposures;
    expect(activeRevision).toContain(
      `dev ≥ ${dev.minimum}/${dev.denominator}、sealed ≥ ${sealed.minimum}/${sealed.denominator}`,
    );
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
