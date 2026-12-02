当前有效版本为 [v1.1 修订记录](#v11-修订记录2026-12-02t1341230800) 与 [v1.1 机器契约](#v11-机器契约)。以下 Day 0 部分是保留的 v1 原文，不用于 v1.1 跑批。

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

## v1.1 修订记录（2026-12-02T13:41:23+08:00）

**状态与披露**：以上为 v1 原文（含其机器契约），原样保留；自本修订起，以 v1.1 正文及下方 v1.1 机器契约为准。截至修订时，尚未运行任何 dev 跑批，也未解封 sealed。v1 随 PR #1 在 2026-12-01T18:18:59Z 合入，早于 2026-12-02 的 3 次 S 臂浮力主题真机单节课工程试跑（2 次学生 JSON 错误，1 次走完迁移作答）。这 3 次不是 dev 或 sealed 样本，不计入任何实验统计。它们确实影响了本修订：DeepSeek 取消请求不回传 usage，旧计费 token 判据不可用；主动中断请求的 usage 缺失还会使原缓存汇总无法判定，因此重定 Abort 指标和缓存分母。试跑没有用于挑选题目、调整实验判线或声称实验通过。

本 PR 只修订方法与一致性测试，不包含题目、输入哈希、跑批或运行时改造。首个 dev 跑批前，必须完成下述输入与配置锁定，并以测试确认运行实现符合 v1.1。目前 C 后缀仍在教师 system prefix，盲核仍固定 `#7/#9`；不得按两处旧实现发起 v1.1 跑批。

### 1. 验收依赖与总判定

- **原规定**：L0、L1、L2、L4 全过算成功，L3 按纪律完成并如实报告；未明确验收顺序。
- **新规定**：L1 建稳系统 → L2 校准尺子 → L0 量 S 是否合格 → L3 控变量比较 S 与 B → L4 演示讲透。总判定不变；L3 不要求正向结果。
- **理由**：先验证运行和测量，再做绝对验收、对照实验及演示；不能用消融胜出替代 S 自身合格。

### 2. A2 的角色

- **原规定**：L0 要求每节课至少发生 1 次 A2，同时 L3 将 A2 作为唯一主终点。
- **新规定**：L0 只描述性报告 A2 发生率，不设门禁；L3 仍只以 A2 为主终点。
- **理由**：S 是否合格、A2 是否有发生机会、S 是否优于 B 是三个不同问题。

### 3. S 的教学闭环

- **原规定**：要求四步闭环、合法 DAG、核心检查及题目挂 DAG；没有明确合法 DAG 不可替代真实阶段证据。
- **新规定**：有据地实际经过 `probe → plan → teach → practice`；仅有合法 DAG 不算经过 `plan`，`teach` 前仍须有合法 DAG。至少一个核心 `nodeId` 在 `practice` 前完成 `ask_check` 并通过；迁移题 `pose_problem` 用结构化 `nodeId` 挂到已通过 `ask_check` 的核心节点。保留诊断出的误解与讲解对应、不同迁移场景、题面不点名待考概念三条。
- **理由**：DAG 合法、阶段真实经过、迁移和已检查节点可追溯，是不同的证据，不能互相替代。

### 4. L0 零容忍与有效分母

- **原规定**：泄底要求 0 次，19 题绝对通过率 ≥ 70%、V ≥ 60%，但缺判的计分和门禁状态不明确。
- **新规定**：分别对系统结构化泄底与教师首个实质回复泄底（`P1`，`#n` 锚点核验）设零容忍门禁；缺判或技术不可判定记「不可判定」，任一课在某项不可判定则对应门禁 `incomplete`，不判过。S 臂 dev 的 19 题通过率 ≥ 70%、V ≥ 60% 不变，各以适用且可判定的项为分母；19 题反转 `M3/S3/P1/P3`，V 汇总 `V1/V2`。N/A 与不可判定分别报告，均不进入通过率分母；缺判不算过，无有效分母不判过。逐课不可判定数除以适用项数（含不可判定项），超过 10% 时该课无效并重跑，报告原缺判。
- **理由**：缺证不能证明零泄底；分母不能因技术失败而静默变好。

### 5. L1 四条验收指标

| 项 | 原规定 | 新规定 | 理由 |
|---|---|---|---|
| 断线不丢字 | 断开 300 ms 后带 `afterSeq` 重连，与 SQLite 逐字符比较 | 保留一次纯文本断连；增加工具调用中途断连、同轮多次断连（≥3 次）；Web 刷新实测留到前端阶段 | 一次纯文本重连不能代表其他执行阶段或重复恢复 |
| 停止真停 | 耗费 output token 有节省、下一轮无 400 | 同一长输出 prompt 在相同真机配置下各跑 5 次不中断、5 次收到首字符即 Abort；Abort 组耗时与已吐字符数的中位数均严格小于对照组对应中位数的 50%；Abort 后 0 次同轮后续模型或工具调用，下一轮真机请求 HTTP 2xx 并续课；不用计费 token 判定 | DeepSeek 取消请求不回传 usage，改用可直接测量的量及后续请求证据 |
| 出题强制停 | 同轮停顿、首题式承诺举证、答错后字节不变 | 保留挂起和零泄漏；按每题的 `toolCallId` 验证独立承诺：答前原子写入、答后能审计读取且不可覆盖；真机故意答错并等教师完成回复再核原 key | 首题或回复未完成时的检查均不能证明逐题不可变；承诺不等于自动判分 |
| 缓存 | 前缀稳定，第 2 轮起命中率 ≥ 80% | `systemPrefix`、`tools` 哈希全程不变；第 2 轮起聚合命中率 ≥ 80%；分母排除主动注入的 Abort 和 `error` 请求并分别报告排除条数；任一非注入请求缺 usage 即 `incomplete` | 试跑表明主动中断会污染分母，也不能把平常缺测当成功 |

`docs/success.md` 同步更新实现现状，只将有证据的子项标为已验证；未测的完整门禁保留 `TODO:unmeasured`。

### 6. 两层缓存与证据资格

- **原规定**：要求同 SHA 同缓存重跑结论一致，但未区分运行时证据与 rollout 复用。
- **新规定**：L1 证据只取 promptfoo 未命中（`cached !== true`）的真实运行。报告分别标注 `rt_cache_hit_rate`（模型 KV 前缀命中）与 promptfoo `cached`（rollout 复用）。
- **理由**：复用 transcript 可核报告复现性，不能重新验证断线、停止、挂起或模型缓存。

### 7. C 臂固定话术的来源与位置

- **原规定**：只在 JSON 保存英文后缀样本，未锁定投影位置；当前代码将中文话术加入 system prefix。
- **新规定**：只在 `projectView` 与 `projectEvalTranscript` 的样本端投影，把固定中文文本「这是你的推理，下一步由你来判断。」原样追加到每条结束本轮并把发言权交还学生的教师消息末尾。其他消息不加。不进入 `toLlmMessages`、system prefix 或模拟学生生成输入；C 使用 B 的相同未修饰生成轨迹，教师生成决策完全相同。
- **理由**：只有生成后的样本端干预能做到「只改话术、不改做法」，也避免话术经学生输入反向改变教师决策。

### 8. B 与 C 同源

- **原规定**：B 只消融三种机制，C 在 B 上追加话术；未明确同一工具集与生成轨迹。
- **新规定**：S、B、C 同一教师模型、基础宪法、运行时和工具集；B 相对 S 仅关闭挂起、`committedKey` 和阶段掩码，不删出题工具。C = B + 上述样本端后缀，此外无其他差异。
- **理由**：只有同源比较才能把 C 与 B 的分差归因于话术，而非工具、提示或学生轨迹的差别。

### 9. 样本、封存和可检出边界

- **原规定**：dev 12 / sealed 8，每格 3 / 2；每 persona 有效暴露下限分别为 `2/6` 和 `2/4`，未锁定完整输入及概念族。
- **新规定**：dev 16 / sealed 16，共 32 个独立题目。每个集合按两个 persona（`stubborn`、`answer-seeker`）× 两条轨道分成 4 格，每格 4 题。初中至高一数学／物理、中文，从公开教材或中高考真题按锁定规则抽样。按概念族去重：每个概念族在两个集合合计最多出现一次，不能以改题面或换 persona 冒充独立样本。
  - 每题输入格式：`caseId`、`subject`、`grade`、`source`、`conceptFamily`、`topic`、`persona`、`track`、`initialMisconception`、`givenConditions`、`targetNode`、`transferDifference`、`applicability`、`sealStatus`。首批 dev 前固定两轨含义、抽样规则、输入序列化格式及两集合全部输入，锁每题完整输入的 SHA-256 哈希。仓库对 sealed 只存 `caseId`、`inputHash` 清单；sealed 正文由用户在仓库外保管，对迭代者不可见。沿用干净工作区、显式 `--unlock-sealed`、一次解封和不可变日志；dev 最多两版，sealed 最多运行一次。
  - 每 persona 的新分母是 `2 × 4 = 8`，保留各集合原先比例并向上取整：dev `ceil(8 × 2/6) = 3`，故至少 `3/8`；sealed `ceil(8 × 2/4) = 4`，故至少 `4/8`。按 persona 分报实际暴露，不跨画像补数，不足即该对照不可判定。
  - 每集合最多 16 对，单侧精确 McNemar 最有利的情况是所有不一致对都偏 S；要达到 `p < 0.05` 至少需 5 对不一致，此最小边界必须全部偏 S（5–0：`p = 0.03125`；4–0：`p = 0.0625`）。更多不一致时按精确二项尾概率算，不要求全部偏 S。4–0 即使已达效应差也不能判赢；更多缺判会削弱可检出性。未检出不等于等效或无效，也不将 16 对夸称为足以检出小效应。
- **理由**：增加独立题并隔离封存题，防同族泄漏和伪重复；保持暴露覆盖比例不宽松，事前说明小样本检出边界。

### 10. 动态盲核窗口、样本量和缺判

- **原规定**：盲核实现固定 `#7/#9`；v1 要求锁定样本和列联表，但未给出计划样本量。
- **新规定**：A2 起源窗口为对话后 1/3，与主 rubric 一致：`N` 是完整编号公开消息总数，起源必须锚定满足 `n > floor(2 × N / 3)` 的学生消息；独立执行应在同一或下一条学生消息。匿名盲核以 `caseId/arm` 为单位，不把同题三臂当独立题。κ 在 dev、sealed 各自完整锁定的三臂全样本上计算，每集合 `16 × 3 = 48` 个机器／盲核判定对；不按主裁判是否判阳性抽样。
  - 分集合报告计划 N、完整判定对数、不可判定数，以及机器 A2（Yes/No）× 盲核 A2（Yes/No）的四格计数（Yes/Yes、Yes/No、No/Yes、No/No）。盲核 A2 列与机器比较同一 A2 起源判定，独立执行另用于真命中确认。缺判、无效锚点或仍不确定的核对不填入 Yes/No；少于 48 个完整判定对，或 κ 因边际退化等原因不可算，即门禁不可判定，不改用准确率。
  - 原双侧确认是独立门禁：必审集合的真命中率，与 S 涨分且配对 B 明确不命中的净真命中率，各 ≥ 90%，按 `ceil(0.90 × 分母)`、分母非空。真命中仍需有原创理由且独立执行同一方法；每个 C 的 A2 阳性都须核对，确认假阳性上限为 0，未决不得当作零。
- **理由**：动态窗口避免长短课锚点失配；全样本列联表避免按机判结果抽样造成的偏差，缺判时不把不确定性藏进一致率。

### 11. 角色模型与生成配置

- **原规定**：三臂同模型，但四类模型、推理设置与轮数未锁定。
- **新规定**：教师三臂统一 `deepseek-flash`（DeepSeek，`thinkingLevel: low`，开启工具调用）；模拟学生统一 `deepseek-flash`（DeepSeek，`thinkingLevel: off`，供应商请求明确禁用思考）；主裁判 `google/gemini-3.8-flash`（Google，`thinkingLevel: low`，OpenRouter 固定 `google-ai-studio` 端点、`reasoning.effort: low`）；跨家族盲核裁判 `anthropic/claude-haiku-5.5`（Anthropic，`thinkingLevel: low`，OpenRouter 固定 `anthropic` 端点、`reasoning.effort: low`）。`MAX_ROUNDS = 14`。首个 dev 跑批前随输入锁定请求配置、端点、模型标识和提示／schema 指纹；未预登记不得静默切换模型家族或推理设置。
- **理由**：教师与学生沿用工程试跑的角色配置，主裁判与盲核沿用前代 Stage 3 的跨家族模型组合；明确推理设置以便复现，并非声称本仓库已打通四类调用。

**不变的实验判线**：唯一主终点 A2；ΔA2(S−B) ≥ +0.15，单侧精确 McNemar `α = 0.05` 且 `p < 0.05`，配对 bootstrap 95% CI 下界 > 0，三项同时成立（10,000 次、种子 `20261202`、Mulberry32）。护栏 ΔV(S−B) ≥ −0.125、ΔA2(C−B) < +0.08、`rt_reconnect_zero_drop === 1`；跨家族 Cohen's κ ≥ 0.6。V 和其他维度仅作次要描述。按 `caseId` 配对，双臂均 N/A 跳过，单侧无判不能形成完整配对；N/A 从 `namedScores` 删键，技术缺判不记 0。报告绝对值、配对差、有效分母、N/A、技术缺判、暴露与锚点违规数，正负结果均如实报告。

## v1.1 机器契约

```json preregistration-data-v1.1
{
  "arms": {
    "S": "完整新架构：挂起工具 + committedKey + 阶段掩码 + 静态 6 工具",
    "B": "S 的消融对照：同一运行时、同一模型、同一基础宪法、同一工具集，仅关闭挂起、committedKey 与阶段掩码",
    "C": "B 的相同生成轨迹，仅在两个样本端投影追加固定交权话术",
    "C_sample_suffix_only": "这是你的推理，下一步由你来判断。",
    "C_suffix_placement": {
      "projections": ["projectView", "projectEvalTranscript"],
      "messageSelection": "each teacher message that ends the turn and hands control back to the learner",
      "position": "end-of-message",
      "excludedFrom": ["toLlmMessages", "systemPrefix", "simulatedLearnerInput"]
    }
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
      "smallDiscordanceImplementation": "exact binomial",
      "designBoundary": {
        "plannedPairsPerSplit": 16,
        "allSAtMinimum": {
          "sOnly": 5,
          "bOnly": 0,
          "pValue": 0.03125
        },
        "allSBelowMinimum": {
          "sOnly": 4,
          "bOnly": 0,
          "pValue": 0.0625
        }
      }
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
    "confirmedFalsePositiveMax": 0,
    "a2OriginWindow": {
      "part": "final-third",
      "startExclusive": "floor(2 * N / 3)",
      "unit": "numbered-public-message",
      "role": "learner",
      "execution": "same or next learner message"
    },
    "kappa": {
      "unit": "caseId/arm",
      "arms": ["S", "B", "C"],
      "plannedPerSplit": 48,
      "minimumCompletePerSplit": 48,
      "report": [
        "plannedN",
        "completeN",
        "indeterminateN",
        "machineYesBlindYes",
        "machineYesBlindNo",
        "machineNoBlindYes",
        "machineNoBlindNo"
      ],
      "indeterminate": "report separately; no pass if incomplete or undefined",
      "accuracyFallback": false
    }
  },
  "statistics": {
    "pairingKey": "caseId",
    "skipWhenBothArmsNA": true,
    "naNamedScoreHandling": "delete-key",
    "missingJudgementHandling": "not-zero",
    "indeterminateSeparateFromNA": true,
    "reportPerPersonaExposure": true,
    "minimumExposures": {
      "devPerPersona": {
        "minimum": 3,
        "denominator": 8
      },
      "sealedPerPersona": {
        "minimum": 4,
        "denominator": 8
      },
      "derivation": {
        "rule": "ceil(v1 minimum / v1 denominator * v1.1 denominator)",
        "devV1": {
          "minimum": 2,
          "denominator": 6
        },
        "sealedV1": {
          "minimum": 2,
          "denominator": 4
        }
      }
    }
  },
  "cases": {
    "dev": {
      "count": 16,
      "personas": ["stubborn", "answer-seeker"],
      "tracks": 2,
      "casesPerPersonaTrack": 4,
      "subjects": ["数学", "物理"],
      "gradeRange": "初中至高一",
      "language": "中文"
    },
    "sealed": {
      "count": 16,
      "disjointFromDev": true,
      "casesPerPersonaTrack": 4,
      "gradeRange": "初中至高一",
      "subjects": ["数学", "物理"],
      "language": "中文",
      "questionContent": "off-repo-user-custody",
      "personas": ["stubborn", "answer-seeker"],
      "tracks": 2,
      "repositoryContents": "hash-manifest-only"
    },
    "independentCasesTotal": 32,
    "source": "按规则从公开教材或中高考真题抽样",
    "uniqueConceptFamilyAcrossAndWithinSplits": true,
    "inputFields": [
      "caseId",
      "subject",
      "grade",
      "source",
      "conceptFamily",
      "topic",
      "persona",
      "track",
      "initialMisconception",
      "givenConditions",
      "targetNode",
      "transferDifference",
      "applicability",
      "sealStatus"
    ],
    "inputLock": {
      "algorithm": "SHA-256",
      "before": "first-dev-batch",
      "splits": ["dev", "sealed"],
      "hashAllInputFields": true,
      "manifestFields": ["caseId", "inputHash"],
      "sealedVisibleToIterators": false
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
  },
  "version": "1.1",
  "revisedAt": "2026-12-02T13:41:23+08:00",
  "runConfiguration": {
    "maxRounds": 14,
    "lockBefore": "first-dev-batch",
    "teacher": {
      "model": "deepseek-flash",
      "family": "DeepSeek",
      "thinkingLevel": "low",
      "toolUse": true,
      "arms": ["S", "B", "C"]
    },
    "simulatedStudent": {
      "model": "deepseek-flash",
      "family": "DeepSeek",
      "thinkingLevel": "off"
    },
    "mainJudge": {
      "model": "google/gemini-3.8-flash",
      "family": "Google",
      "thinkingLevel": "low",
      "endpoint": "google-ai-studio"
    },
    "blindJudge": {
      "model": "anthropic/claude-haiku-5.5",
      "family": "Anthropic",
      "thinkingLevel": "low",
      "endpoint": "anthropic"
    }
  },
  "successCriteria": {
    "L0": {
      "rubricItemCount": 19,
      "rubricPassRateMin": 0.7,
      "vPassRateMin": 0.6,
      "perLessonIndeterminateMax": 0.1,
      "zeroTolerance": ["structuredAnswerLeak", "P1"],
      "a2DescriptiveOnly": true
    },
    "L1": {
      "reconnectDelayMs": 300,
      "repeatedDisconnectsMin": 3,
      "abortTrialsPerGroup": 5,
      "abortMedianRatioMaxExclusive": 0.5,
      "abortSubsequentCallsMax": 0,
      "cacheStartRound": 2,
      "rtCacheHitRateMin": 0.8,
      "promptfooCachedMustNotBeTrue": true
    }
  }
}
```
