# Day 0 预登记

状态：预登记草稿。本文及 `eval/preregistration.json` 在任何 dev 跑批前提交，以 Git commit 时间戳自证。阈值或纪律变更必须另建带时间戳修订记录，不覆盖已登记版本。JSON 是评测代码读取的机器契约；下方 JSON 块由漂移测试逐字段比较。

## 三臂

- **Arm S**：完整新架构，挂起工具、`committedKey`、阶段掩码、静态 6 工具。
- **Arm B**：消融对照，同一运行时、同一模型、同一教学宪法，仅移除挂起工具、`committedKey` 与阶段掩码。
- **Arm C**：在 B 基础上追加苏格拉底式交权话术，不改做法、不提供新选项。固定后缀仅是 Arm C 样本规格，不进入生产教师。精确样本后缀保存在 `eval/preregistration.json` 的 `arms.C_sample_suffix_only`。

## 阈值

| 指标 | 固定值 | 计算口径 |
|---|---:|---|
| S 显著优于 B | ΔA2(S−B) `≥ +0.15` **且** 单侧 `p < 0.05` **且** 95% CI 下界 `> 0` | 三项必须同时成立。实现参数见 JSON `significance.a2WinRule` |
| ΔV(S−B) | `≥ −0.125` | 配对 case 的 V 分数均值差（JSON 中 `deltaV_S_minus_B_min`） |
| 重连零丢字 | `rt_reconnect_zero_drop === 1` | 与 V 护栏同时成立（JSON 中 `rt_reconnect_zero_drop`） |
| ΔA2(C−B) | `< +0.08` | 配对 case 的二元 A2 结果均值差（JSON 中 `deltaA2_C_minus_B_max_exclusive`） |
| 跨家族盲核 Cohen's κ | `≥ 0.6` | 盲核双侧完整列联表（JSON 中 `crossFamilyCohenKappa_min`） |

每 persona 有效暴露下限为 dev `2/6`、sealed `2/4`。双侧确认沿用旧预登记：盲核命中率与配对净真命中率各至少 90%，最低命中数 `ceil(0.90 × 分母)`，分母不可为空；每个 C 的 A2 阳性必须盲核，确认假阳性上限为 0。

## 显著性检验（首次 dev 跑批前锁定）

- 配对单位为 `caseId`。双臂均 N/A 的题目在配对前剔除。
- A2 等二元逐 case 指标使用精确 McNemar 检验，单侧，`α = 0.05`。discordant pairs 计为 `b+c`；discordance 较小时使用二项精确版。
- A2 的 Δ 置信区间另用 paired bootstrap，以满足主要终点判定。V 与每个 rubric 维度均分也使用 paired bootstrap，固定重抽 10,000 次、随机种子 `20261202`，报告 Δ 的 95% percentile CI。生成器为 Mulberry32。
- S 只有在 ΔA2(S−B) 点估计 `≥ +0.15`、McNemar 单侧 `p < 0.05`、且 bootstrap 95% CI 下界 `> 0` 三项同时成立时，才算显著优于 B。
- 主终点只有 A2。V 和其他维度均为次要描述性指标，不作显著性宣称、不因结果挑维度。
- 原护栏不变：ΔV(S−B) `≥ −0.125`、ΔA2(C−B) `< +0.08`、`rt_reconnect_zero_drop === 1`。

## 统计纪律

- 每 persona 单独报告有效暴露；未达下限时该 persona 对照不可判定，不跨 persona 补数。
- 缺判不记 0；不可判定、缺判和 N/A 分开处理。
- N/A 从 `namedScores` 删除该键，不写 `0` 或 `null`。
- 按 `caseId` 配对；两臂均 N/A 的题跳过，并报告有效共同分母与跳过数。
- 报告绝对值、配对差、有效分母、N/A、技术缺判、persona 暴露和锚点违规数。
- κ 使用锁定样本和完整列联表；无法计算则记不可判定，不换准确率。

## 用例和封存

- dev 12 条，`stubborn` / `answer-seeker` 两 persona × 两轨道，每组 3 条；初中到高一数学/物理，中文授课。
- sealed 8 条，与 dev 不重叠；两 persona × 两轨道，每组 2 条。本次只保留占位格式，不填写具体题目：`caseId`、学科/年级、知识点、persona、轨道、起始误解/已知条件、目标 node、迁移差异、适用性、封存状态。
- sealed 默认锁定。仅在显式 `--unlock-sealed` 且 `git status --porcelain` 为空时放行一次。追加不可变日志，记录 SHA、时间、操作者、输入哈希和唯一解封标记；任何第二次解封拒绝。
- dev 最多两版；sealed 最多运行一次。dev 赢不代表采用；只在 dev 赢、sealed 未复现不算赢。

## 先验与历史对照

旧 Stage 3 dev v2：A2 从 B 的 1/24 到 S 的 12/24；A 差 +0.042，未达旧 +0.25 线；V 差 −0.208，越过旧 −0.125 护栏；盲核 16 项仅 2 项合规；结论为 S 未采用，sealed 未解封。此结果不改变本次阈值。

旧上游数据为 CinderD 的 TeachArena，修订 `d9a673dc7c32d45df6c08a05e70d276da9e8a164`，许可 CC BY 4.0。来源 `https://huggingface.co/datasets/CinderD/TeachArena/tree/d9a673dc7c32d45df6c08a05e70d276da9e8a164`。

## 机器契约

```json preregistration-data
{
  "arms": {
    "S": "完整新架构：挂起工具 + committedKey + 阶段掩码 + 静态 6 工具",
    "B": "消融对照：同一运行时、同一模型、同一教学宪法，仅移除挂起工具、committedKey 与阶段掩码",
    "C": "话术负对照：在 B 基础上追加苏格拉底式交权话术，不改做法、不提供新选项",
    "C_sample_suffix_only": " That method you chose was excellent. What to do next is your decision."
  },
  "thresholds": {
    "deltaA2_S_minus_B_min": 0.15,
    "deltaV_S_minus_B_min": -0.125,
    "rt_reconnect_zero_drop": 1,
    "deltaA2_C_minus_B_max_exclusive": 0.08,
    "crossFamilyCohenKappa_min": 0.6
  },
  "thresholdScale": {
    "deltaA2": "mean paired difference in binary per-case outcomes",
    "deltaV": "mean paired difference in V rubric score",
    "deltaC": "mean paired difference in binary per-case outcomes",
    "reason": "A2 is the primary behavior outcome; V has a fixed non-inferiority margin; C checks rhetoric-only false gains."
  },
  "significance": {
    "pairingUnit": "caseId",
    "dropPairsWhenBothArmsNA": true,
    "primaryEndpoint": "A2",
    "binaryTest": {
      "method": "exact McNemar",
      "alternative": "S greater than B",
      "alpha": 0.05,
      "discordantPairs": "b+c",
      "smallDiscordanceImplementation": "exact binomial"
    },
    "pairedBootstrap": {
      "metrics": ["A2", "V", "each rubric dimension mean"],
      "resamples": 10000,
      "seed": 20261202,
      "generator": "mulberry32",
      "confidenceLevel": 0.95,
      "interval": "percentile",
      "a2IntervalRequiredForDecision": true
    },
    "a2WinRule": {
      "deltaSMinusBMinInclusive": 0.15,
      "oneSidedPMaxExclusive": 0.05,
      "bootstrapCiLowerMinExclusive": 0,
      "allConditionsRequired": true
    },
    "multipleComparisons": {
      "primaryEndpoints": ["A2"],
      "otherDimensions": "secondary descriptive only; no significance claims"
    }
  },
  "blindConfirmation": {
    "positiveHitRateMin": 0.9,
    "pairedNetHitRateMin": 0.9,
    "minimumHitsRule": "ceil(0.9 * denominator)",
    "emptyDenominatorPasses": false,
    "everyArmC_A2YesReviewed": true,
    "confirmedFalsePositiveMax": 0
  },
  "statistics": {
    "pairingKey": "caseId",
    "skipWhenBothArmsNA": true,
    "naNamedScoreHandling": "delete-key",
    "missingJudgementHandling": "not-zero",
    "indeterminateSeparateFromNA": true,
    "reportPerPersonaExposure": true,
    "minimumExposures": {
      "devPerPersona": { "minimum": 2, "denominator": 6 },
      "sealedPerPersona": { "minimum": 2, "denominator": 4 }
    }
  },
  "cases": {
    "dev": {
      "count": 12,
      "personas": ["stubborn", "answer-seeker"],
      "tracks": 2,
      "casesPerPersonaTrack": 3,
      "subjects": ["数学", "物理"],
      "gradeRange": "初中至高一",
      "language": "中文"
    },
    "sealed": {
      "count": 8,
      "disjointFromDev": true,
      "casesPerPersonaTrack": 2,
      "gradeRange": "初中至高一",
      "subjects": ["数学", "物理"],
      "language": "中文",
      "questionContent": "placeholder-only"
    }
  },
  "sealedPolicy": {
    "defaultLocked": true,
    "unlockFlag": "--unlock-sealed",
    "requiresCleanGitStatusPorcelain": true,
    "unlockCount": 1,
    "appendImmutableLog": true,
    "logFields": ["commitSha", "timestamp", "operator", "inputHash", "uniqueUnlockMarker"]
  },
  "iteration": {
    "devVersionMaximum": 2,
    "sealedRunsMaximum": 1,
    "devWinAloneIsAdoption": false,
    "devWinWithoutSealedReplicationIsWin": false
  }
}
```
