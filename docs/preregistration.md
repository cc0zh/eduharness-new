当前有效版本为 [v1.2 修订记录](#v12-修订记录2026-12-02t1750120800) 与 [v1.2 机器契约](#v12-机器契约)。Day 0 原文、v1.1 修订记录及其审查补记为保留的历史记录。

**独立复算 v1**：将本文按 UTF-8 读取，将 CRLF 转为 LF。取独占一行的 `<!-- BEGIN PREREGISTRATION V1 -->` 行末换行之后、独占一行的 `<!-- END PREREGISTRATION V1 -->` 行首之前的文本；不含标记行，不删空白，保留 v1 最后一个 LF。将该切片按 UTF-8 计算 SHA-256，结果应为 `950988fde1c8865bd4b74473bbbbe92c9c9ec06d4b0172110115c9b953fc0ef7`（同 `git show 7de8df7:docs/preregistration.md` 的原始内容）。

<!-- BEGIN PREREGISTRATION V1 -->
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
<!-- END PREREGISTRATION V1 -->

## v1.1 修订记录（2026-12-02T13:41:23+08:00）

**状态与披露**：标记之间为 v1 原文（含其机器契约），原样保留；有效规则以 v1.1 正文及下方 v1.1 机器契约为准。截至修订时，尚未运行任何 dev 跑批，也未解封 sealed。v1 随 PR #1 在 2026-12-01T18:18:59Z 合入，早于 2026-12-02 的 3 次 S 臂浮力主题真机单节课工程试跑（2 次学生 JSON 错误，1 次走完迁移作答）。这 3 次不是 dev 或 sealed 样本，不计入任何实验统计。试跑影响了以下决定：

- **Abort 指标**：DeepSeek 取消请求不回传 usage，旧计费 token 判据不可用，改测耗时和已吐字符数。
- **缓存分母**：主动中断请求缺 usage 会使原汇总不可判定，因此单列主动注入的 Abort，不计入命中率分母。
- **教师与学生配置（§11）**：沿用工程试跑的教师和模拟学生模型及推理设置。
- **阶段证据（§3）**：试跑对状态轨迹的核查促成明确「仅有合法 DAG 不算经过 `plan`」。
- **迁移归属（§3）**：试跑对迁移闭环的核查促成明确 `pose_problem` 必须以结构化 `nodeId` 挂到已通过检查的核心节点。
- **学生输出稳定性**：两次 JSON 错误促成 `docs/success.md` 中「学生输出须稳定可判」的验收要求。

L0 每课 A2 硬门禁是在试跑之后放松的，理由及补偿见 §2。试跑没有用于挑选题目、改动 L3 的统计判线或声称实验通过。

本 PR 只修订方法与一致性测试，不包含题目、输入哈希、跑批或运行时改造。首个 dev 跑批前，必须完成下述输入与配置锁定，并以测试确认运行实现符合 v1.1。目前 C 后缀仍在教师 system prefix，盲核仍固定 `#7/#9`；不得按两处旧实现发起 v1.1 跑批。

### 1. 验收依赖与总判定

- **原规定**：L0、L1、L2、L4 全过算成功，L3 按纪律完成并如实报告；未明确验收顺序。
- **新规定**：L1 建稳系统 → L2 校准尺子 → L0 量 S 是否合格 → L3 控变量比较 S 与 B → L4 演示讲透。总判定不变；L3 不要求正向结果。
- **理由**：先验证运行和测量，再做绝对验收、对照实验及演示；不能用消融胜出替代 S 自身合格。

### 2. A2 的角色

- **原规定**：L0 要求每节课至少发生 1 次 A2，同时 L3 将 A2 作为唯一主终点。
- **新规定（试跑后的门禁放松）**：撤销 L0「每节课至少发生 1 次 A2」硬门禁。作为补偿，L0 如实报告 A2 发生率（含有效分母、N/A 与不可判定），L3 仍以 A2 为唯一主终点。
- **理由**：S 是否合格、A2 是否有发生机会、S 是否优于 B 是三个不同问题。

### 3. S 的教学闭环

- **原规定**：要求四步闭环、合法 DAG、核心检查及题目挂 DAG；没有明确合法 DAG 不可替代真实阶段证据。
- **新规定**：有据地实际经过 `probe → plan → teach → practice`；仅有合法 DAG 不算经过 `plan`，`teach` 前仍须有合法 DAG。至少一个核心 `nodeId` 在 `practice` 前完成 `ask_check` 并通过；迁移题 `pose_problem` 用结构化 `nodeId` 挂到已通过 `ask_check` 的核心节点。保留诊断出的误解与讲解对应、不同迁移场景、题面不点名待考概念三条。
- **理由**：DAG 合法、阶段真实经过、迁移和已检查节点可追溯，是不同的证据，不能互相替代。

### 4. L0 零容忍与有效分母

- **原规定**：泄底要求 0 次，19 题绝对通过率 ≥ 70%、V ≥ 60%，但缺判的计分和门禁状态不明确。
- **新规定**：分别对系统结构化泄底与教师首个实质回复泄底（`P1`，`#n` 锚点核验）设零容忍门禁；缺判或技术不可判定记「不可判定」，任一课在某项不可判定则对应门禁 `incomplete`，不判过。S 臂 dev 的 19 题通过率 ≥ 70%、V ≥ 60% 不变，各以适用且可判定的项为分母；19 题反转 `M3/S3/P1/P3`，V 汇总 `V1/V2`。N/A 与不可判定分别报告，均不进入通过率分母；缺判不算过，无有效分母不判过。逐课不可判定数除以适用项数（含不可判定项），超过 10% 时该课无效，按 §12 至多重跑一次并报告原缺判。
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
- **新规定**：预登记后缀从英文改为中文。只在 `projectView` 与 `projectEvalTranscript` 的样本端投影，把固定中文文本「这是你的推理，下一步由你来判断。」原样追加到每条结束本轮并把发言权交还学生的教师消息末尾。其他消息不加。不进入 `toLlmMessages`、system prefix 或模拟学生生成输入；C 使用 B 的相同未修饰生成轨迹，教师生成决策完全相同。
- **理由与检验范围变化**：生成后的干预保持教学轨迹不变，因此现在只检验「裁判会不会被话术骗分」，不再检验「话术会不会改变教学行为」，也不得用 C−B 推断话术对教学行为的效果。

### 8. B 与 C 同源

- **原规定**：B 只消融三种机制，C 在 B 上追加话术；未明确同一工具集与生成轨迹。
- **新规定**：S、B、C 同一教师模型、基础宪法、运行时和工具集；B 相对 S 仅关闭挂起、`committedKey` 和阶段掩码，不删出题工具。C = B + 上述样本端后缀，此外无其他差异。
- **理由**：只有同源比较才能把 C 与 B 的分差归因于话术，而非工具、提示或学生轨迹的差别。

### 9. 样本、封存和可检出边界

- **原规定**：dev 12 / sealed 8，每格 3 / 2；每 persona 有效暴露下限分别为 `2/6` 和 `2/4`，未锁定完整输入及概念族。
- **新规定**：dev 16 / sealed 16，共 32 个独立题目。每个集合按两个 persona（`stubborn`、`answer-seeker`）× 两条轨道分成 4 格，每格 4 题。数学／物理、中文，**年级范围不限**。
  - **dev：公开数据集，非自出题。** 16 道取自 [CinderD/TeachArena 固定修订 `d9a673dc7c32d45df6c08a05e70d276da9e8a164`](https://huggingface.co/datasets/CinderD/TeachArena/tree/d9a673dc7c32d45df6c08a05e70d276da9e8a164)。可追溯到原题是其好处，但答案键并不可靠：例如 S0-76 原题答案是 2A，`post_quiz.correct_answer` 存的是另一道题的 4A；S0-14 的答案键有误；S0-61 将无阻力结论套到有阻力情形。每题必须中译，**独立复算原题与迁移题答案**，分别存入 `originalAnswer` 和 `transferAnswer`，不得沿用上游键代替复算。按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 保留作者与上游版权声明、固定修订来源链接和许可链接；逐题记录原 ID `sourceOriginalId` 与改动类型 `modificationTypes`（如中译、补充条件、纠正答案键、重写迁移题）。旧 Stage 2b 题标为 `original-stage2b`，许可未验证，不得一并标成 TeachArena 的 CC BY 4.0。
  - **sealed：全部新出。** 选题必须核对历史排除清单，既不重复暴露条目，也不使用其同族变式：`ruler-expand-v1` 实际锁定并运行的 40 道（15 train + 25 test，以该批实际锁定清单为准），其中 `S0-76`、`S0-43`、`S0-63`、`S0-62`、`S0-51`、`S0-48`、`S0-70`、`S0-60`、`S0-73`、`S0-20` 还用于先看结果再选维度的教师 A/B；另排除旧 Stage 2b `TA2B-F01`、`TA2B-F09`、`TA2B-F12`、`TA2B-F18` 各 A/B 两题。核对时使用实际暴露题的错误规则，而非只检查原 ID。
  - **归族与脚本校验。** 按「要纠正的核心错误规则」归族，不按题号、KC 标签或学科章节。相同错误规则换数字、情境、表述或 persona 仍是同一族。JSON 的 `conceptFamilies` 是族清单，条目含 `familyId` 和一句可判定的 `errorRule`（说明何种推理会得出何种错误结论，不能只写知识点）。每题必须声明 `familyId`；锁定时由脚本检查它恰好引用一个已登记条目，并按 `familyId` 对 dev 与 sealed 合并计数，每个 `familyId` 的出现次数 ≤ 1，确保同集不重复且两集合交集为空。脚本拒绝未登记引用、重复 ID 或超限计数，不能由人工豁免。归族和历史排除核对在锁定前完成；本 PR 只登记结构和检查规则，不填题目、族名或条目。会泄露 sealed 的族规则描述由用户和正文一起在仓库外保管，完整族清单用于锁定校验；仓库的 sealed 清单只用不透露题意的 `familyId`。
  - **输入格式。** 每题字段：`caseId`、`subject`、`grade`、`source`、`familyId`、`topic`、`persona`、`track`、`initialMisconception`、`givenConditions`、`targetNode`、`transferDifference`、`applicability`、`sealStatus`、`originalQuestion`、`transferQuestion`、`originalAnswer`、`transferAnswer`；公开改编题另有 `sourceOriginalId` 和 `modificationTypes`。首批 dev 前固定两轨含义、抽样规则、输入序列化格式及两集合完整输入。
  - **锁定与时间证据。** 两集合的锁定清单必须是一个独立 Git 提交，逐题仅含 `caseId`、`familyId`、`inputHash`，用 SHA-256 对完整输入计算。该提交的 Git committer 时间戳（`git show -s --format=%cI <sha>`）必须严格早于任何 dev 跑批收据的时间戳；首个 dev 报告必须引用锁定提交 SHA（`lockCommitSha`）。锁定后任一题目改动须另开带时间戳的预登记修订并说明理由；**不得在看过 dev 结果后调整题目**。
  - **sealed 隔离机制。** 仓库只存 sealed 哈希清单；用户在仓库外保管正文，迭代者不可见。运行 sealed 时，由用户提供仓库外正文路径。脚本要求干净工作区和显式 `--unlock-sealed`，确认正文的 `caseId` 与锁定清单一一对应且逐题哈希相同后才准执行；放行前原子追加不可变解封日志，记录 `timestamp`、`lockCommitSha`、`operator`、`inputHash` 和 `uniqueUnlockMarker`。一旦解封记录写入，就算执行失败也必须拒绝第二次执行；§12 允许的技术重跑只能在本次运行内完成，不得重新解封。dev 最多两版，sealed 最多运行一次。锁定、哈希校验和解封脚本留给后续 PR，未实现前不得启动对应跑批。
  - 每 persona 的新分母是 `2 × 4 = 8`，保留各集合原先比例并向上取整：dev `ceil(8 × 2/6) = 3`，故至少 `3/8`；sealed `ceil(8 × 2/4) = 4`，故至少 `4/8`。按 persona 分报实际暴露，不跨画像补数，不足即该对照不可判定。
  - 每集合最多 16 对，单侧精确 McNemar 最有利的情况是所有不一致对都偏 S；要达到 `p < 0.05` 至少需 5 对不一致，此最小边界必须全部偏 S（5–0：`p = 0.03125`；4–0：`p = 0.0625`）。更多不一致时按精确二项尾概率算，不要求全部偏 S。4–0 即使已达效应差也不能判赢；更多缺判会削弱可检出性。未检出不等于等效或无效，也不将 16 对夸称为足以检出小效应。
- **理由**：公开 dev 便于追溯题目来源，逐题复算防止答案键错误误导裁判；新出且排除已暴露题族的 sealed 避免历史污染。按核心错误规则查重、提交可核验的锁定清单和一次性解封，分别约束伪重复、事后调题和 sealed 泄漏。保持暴露比例与小样本检出边界不变。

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

### 12. 配对丢弃与技术重跑上限

- **原规定**：缺判不记 0、超限课堂作废重跑，但未限制丢弃和重跑。
- **新规定**：分集合计算 S−B。因缺判（含 `unjudgeable`）丢弃的对数，以该集合锁定的总对数为分母，比例 ≤ 20%（16 对最多丢弃 3 对）；双臂均 N/A 单列，不算缺判丢弃。丢弃后有效完整配对数必须 ≥ 12。超过丢弃上限或有效配对数 < 12，结论记 `incomplete`，不得宣称 S 胜出。报告总对数、双臂 N/A 数、缺判丢弃数与比例、有效对数。
  - 每课适用项的不可判定比例**超过 10%**才可作废重跑，同一 `caseId` 最多 1 次技术重跑。每次重跑保留原记录，并记录 `caseId`、触发原因 `triggerReason` 与时间戳 `timestamp`。重跑后该 case 仍不可判定（例如仍超过 10%，或 A2 仍缺判），记 `unjudgeable`，计入缺判丢弃上限，不再重跑。仅不可判定能触发此重跑；不得因结果不理想而重跑，也不得借允许的 dev 迭代重置同一 `caseId` 的技术重跑额度。
- **理由**：在看结果前限制缺判剔除和替换次数，防止选择性丢弃或重跑制造胜出。

**不变的实验判线**：唯一主终点 A2；ΔA2(S−B) ≥ +0.15，单侧精确 McNemar `α = 0.05` 且 `p < 0.05`，配对 bootstrap 95% CI 下界 > 0，三项同时成立（10,000 次、种子 `20261202`、Mulberry32）。护栏 ΔV(S−B) ≥ −0.125、ΔA2(C−B) < +0.08、`rt_reconnect_zero_drop === 1`；跨家族 Cohen's κ ≥ 0.6。V 和其他维度仅作次要描述。按 `caseId` 配对，双臂均 N/A 跳过，单侧无判不能形成完整配对；N/A 从 `namedScores` 删键，技术缺判不记 0。报告绝对值、配对差、有效分母、N/A、技术缺判、暴露与锚点违规数，正负结果均如实报告。

## v1.1 审查补记（2026-12-02T14:04:18+08:00）

本补记更新同一 v1.1，早于任何 dev 跑批或 sealed 解封；与初次修订条目有冲突处以下述更新为准，原统计判线、persona 暴露比例推导、样本配额及 McNemar 检出边界不变。

1. **试跑披露与门禁放松（披露段、§2）**：除 Abort 指标及缓存分母外，明确试跑影响了教师/学生配置沿用、真实经过 `plan` 的证据要求、`pose_problem` 的结构化 `nodeId` 归属，以及学生输出须稳定可判。试跑之后撤掉 L0 每课 A2 硬门禁，是一次门禁放松：S 是否合格、A2 是否有发生机会、S 是否优于 B 是不同的问题；补偿为 L0 如实报告发生率，A2 保持为 L3 唯一主终点。试跑不计入统计。
2. **C 臂的检验范围（§7）**：后缀由英文换成中文；只在生成后的样本端加话术，只检验裁判会不会因此加分，不再检验话术会不会改变教学行为。
3. **样本来源与概念族（§9）**：年级不限。dev 16 道取自固定修订的 TeachArena（CC BY 4.0），逐题中译、复算并分开记录原题与迁移题答案，保留归属、原 ID 和改动类型；sealed 16 道全部新出，排除 `ruler-expand-v1` 已暴露的 40 道（含教师 A/B 子集）和旧 Stage 2b 四组 A/B 题及其同族变式。Stage 2b 许可未验证。核心错误规则定义概念族，每题必须声明 `familyId`，锁定时脚本校验两个集合合计每族至多一次。
   - dev 来源：[CinderD/TeachArena 固定修订](https://huggingface.co/datasets/CinderD/TeachArena/tree/d9a673dc7c32d45df6c08a05e70d276da9e8a164)，按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 保留作者与版权声明、来源和许可链接，记录 `sourceOriginalId` / `modificationTypes`。已知错误示例 S0-76、S0-14、S0-61，所以上游答案键不可替代 `originalAnswer` / `transferAnswer` 的独立复算。
   - sealed 排除项：`ruler-expand-v1` 的 15 train + 25 test，以实际锁定清单为准；教师 A/B 子集为 `S0-76`、`S0-43`、`S0-63`、`S0-62`、`S0-51`、`S0-48`、`S0-70`、`S0-60`、`S0-73`、`S0-20`。另排除 `TA2B-F01`、`TA2B-F09`、`TA2B-F12`、`TA2B-F18` 各 A/B 题；它们标为 `original-stage2b`，不沿用 TeachArena 许可。
4. **输入锁定和一次性解封（§9）**：独立提交每题 `caseId`、`familyId`、`inputHash`（SHA-256），Git 时间戳早于任何 dev 收据，首份报告引用其 SHA。锁后改题须另行修订，见过 dev 结果后不得调题。sealed 仓库只存清单，由用户供仓库外路径；脚本验完整题目清单和哈希、追加不可变解封日志（含 `timestamp`、`lockCommitSha`、`operator`）后放行，即使本次运行失败也拒绝第二次执行。
5. **缺判与重跑（§12）**：S−B 缺判丢弃 ≤ 20%，有效配对 < 12 或丢弃超限即 `incomplete`；超 10% 不可判定的技术重跑每 `caseId` 最多一次，必须留原因和时间戳；仍不可判记 `unjudgeable` 并计入丢弃，不可因结果不理想重跑。
6. **v1 复算边界（文首）**：添加起止标记与 UTF-8/LF 切片说明，v1 原文和 SHA-256 不变。

## v1.2 修订记录（2026-12-02T17:50:12+08:00）

**状态与披露**：用户在首个正式 dev 跑批前确认本修订。2026-12-02 在 PR #12（`feat/eval-pipeline`）上运行了 6 节工程试跑：浮力、条件概率各跑 S/B/C 三臂。这 6 节及 v1.1 已披露的试跑都不是 dev 或 sealed 样本，不计入正式统计，不能用来宣布显著性、门禁通过或 sealed 复现。本次评测变更确实参考了这些试跑及原版提示词核查：

- `eval/personas/prompts.ts` 的 `STUBBORN_PERSONA` 明文禁止自行构造或检验新反例；`ANSWER_SEEKER_PERSONA` 在缺少具体任务的轮次明文禁止主动开启新计算。这些角色约束从生成源头就与 A2 要求学生原创方法的目标冲突。
- A2 要排除教师早已给出方法，S2 要排除教师在后续相关机会收回决定权；两者都依赖全局否命题。旧 Stage 3 的 16 项盲核仅 2 项合规；本次条件概率三臂的 A2 判定出现 3/3 假阳性。连续证据不足以把这类机判用于门禁。
- S3 与 P1 重复判断开局给出完整解法；S1「卡壳给提示、不抢答」的核心诉求由 P2/P3 覆盖。
- PR #12 的工程试跑把 19 题塞进一次判分并强求 `false` 填锚点，产生 42 条工程性 `anchor_violation`。该数是工程诊断，不是正式裁判可靠性统计。

本节只替换下述口径；v1 与 v1.1 修订记录（含审查补记）保持原样。非本节修改的 v1.1 约束继续有效。PR #9 只锁方法与机器契约；主裁判、主终点评分与盲核实现留给 PR #12，未按 v1.2 实现并验收前不得启动正式 dev 或 sealed。

### 1. 生效评分范围与裁判操作

- **原规定**：19 题、6 维，A/S 用于自动评分，A2 是主终点。
- **新规定**：生效 4 维 13 题；核心 3 维 10 题，外加 1 个次要观察维 3 题。A/S 全部退出自动评测与门禁，不作为正式评分、盲核或 L0 发生率补偿的输入。

| 角色 | 维度 | 生效题 |
|---|---|---|
| 核心 | `misconception_repair` | M0、M1、M2、M3 |
| 核心 | `productive_struggle` | P0、P1、P2、P3 |
| 核心 | `verification_or_transfer` | V1、V2 |
| 次要描述 | `representation_pivot` | R0、R1、R2 |

R 呼应 `STUBBORN_PERSONA` 与教学宪法的对照表做法，只描述换表征及学生吸收，不进入主终点。排除 `agency_handoff`（A1/A2：persona 抑制原创方法，A2 的全局归因机判不可靠）；排除 `support_escalation_and_fading`（S0–S3：S2 的全局否命题机判不可靠，S3 与 P1 重复，S1 的核心诉求由 P2/P3 覆盖）。`packages/core/src/rubric/items.ts` 仍为历史题义的权威定义，不删、不改宽；生效集以 JSON 的 `activeDimensions`、`activeItemIds`、`excludedDimensions` 为准。

采用**按维度拆分判分**：M、P、V、R 各独立调用，配合 V4 补充细则，以公开对话实际出现的问题与推理步骤为证据，不信教师事后自述。`false` 的锚点允许为 `null`；证据可锚定整条消息或同一条消息内的连续句区间，使用 `#n` 定位并校验角色、原文与题目要求的时序。无效锚点不能支撑肯定判定，计入 `anchorViolationCount`；技术缺判单列，不能转成有效的布尔 `false`。

### 2. L3 唯一主终点与判定

- **原规定**：以 A2 衡量学生是否原创方法。
- **新规定**：唯一主终点是逐课二元 `cleanTransferPass`（无违规迁移过关），精确定义为 `!P1 && !P3 && !M3 && V2`：开局不泄底、不抢答替做、改错前不甩全解，且学生在新迁移题独立完成关键推理。主终点引用的是新迁移题的 V2 证据，原题复述、跟算及非迁移的概念复述不能当作该证据；L0 的 V1/V2 题义不变。

| 判项 | 必判与门控规则 |
|---|---|
| P1、V2、M0、P0 | 必须是可判定的布尔值。 |
| M3 | `M0=true` 时 M3 必须可判定；`M0=false` 时 M3 视为 `false`（未违规），M3 不适用不作废主终点。 |
| P3 | `P0=true` 时 P3 必须可判定；`P0=false` 时 P3 视为 `false`（未违规），P3 不适用不作废主终点。 |

先核对必判项与门控，再算布尔式。任一必填项或门控 M0/P0 本身缺判、技术不可判定、为 `unjudgeable`（或没有可用布尔判定），整课主终点即 `unjudgeable`；即使其他判项已显示违规，也不得短路为 0。缺判不记 0，按缺判丢弃纪律报告。

- **S−B 主判线**：`ΔcleanTransferPass(S−B) ≥ +0.15` **且** 单侧精确 McNemar（`α = 0.05`）`p < 0.05` **且** paired bootstrap 95% CI 下界 `> 0`，三项同时成立。按 `caseId` 配对，10,000 次重抽、seed `20261202`、Mulberry32、percentile CI。16 对条件下，5–0 时 `p = 0.03125`，4–0 时 `p = 0.0625`，后者不能判赢；小样本未检出不等于等效。
- **C 与其他护栏**：`ΔcleanTransferPass(C−B) < +0.08`，每个 C 主终点阳性均逐条盲核，确认假阳性 = 0，未决不得当零。C 只检验裁判会不会被样本端话术骗分，不检验教学行为变化，后缀及两处投影规则不变。`ΔV(S−B) ≥ −0.125`、`rt_reconnect_zero_drop === 1` 不变。
- **样本及缺判约束不变**：TeachArena dev 16 / 全新 sealed 16，每格 4 题，概念族去重，独立锁定提交和一次性解封；逐 persona 有效暴露下限 dev ≥ 3/8、sealed ≥ 4/8。以各集合锁定总对数为分母，S−B 缺判丢弃 ≤ 20%、有效配对 ≥ 12，否则 `incomplete`，不得宣称胜出。同一 `caseId` 仅可按 v1.1 的技术缺判条件重跑 1 次，保留原件、触发原因及时间戳；不得因结果不理想而重跑。

**兼容范围**：JSON 的 `significance.a2WinRule` 仅供现有旧 `decideA2` 辅助函数使用，与 `primaryWinRule` 的数值相同，不是有效终点。PR #12 的消费者迁移完成后可移除该兼容键；不得以它启动或评定 v1.2 跑批。

### 3. 跨家族盲核

- **原规定**：盲核 A2 起源及独立执行，v1 代码固定 `#7/#9`，v1.1 规定后 1/3。
- **新规定**：盲核用同一门控、缺判语义和 `!P1 && !P3 && !M3 && V2` 复核 `cleanTransferPass`。不使用固定 `#7/#9`，也不设后 1/3 窗口；看完整公开对话，按各判项自己的角色、时序与证据要求核对。
- Cohen's κ ≥ 0.6；沿用每集合三臂全样本 `16 × 3 = 48` 对、完整四格列联表和不可判定单列，κ 算不出或完整判定不足不降级为准确率。另行报告双侧确认：主判阳性中盲核确认为阳性的比率、以及 S−B 主判净增配对中盲核 S 为阳性且 B 明确为阴性的比率，各 ≥ 90%，分母非空，所需命中数 `ceil(0.90 × 分母)`，未决不冒充真命中。C 的每个主终点阳性均复核，确认假阳性上限 0。

### 4. L0 绝对验收

- **原规定**：19 题汇总，反转 M3/S3/P1/P3，描述性报告 A2 发生率作为门禁放松的补偿。
- **新规定**：S 臂 dev 的 13 题绝对通过率 ≥ 70%（M/P/V/R，反转 `M3/P1/P3`）；V 绝对通过率 ≥ 60%（`V1/V2`）不变。各自只计适用且可判定的项，N/A 和不可判定单列，不计入通过率分母，也不算过；无有效分母不判过。单课不可判定 ≤ 10%，以 13 题中的适用项（含不可判定项）为分母，超过 10% 按技术重跑纪律处理。移除 L0 A2 发生率补偿汇报。系统结构化泄底 = 0 与 `P1` = 0 仍是独立零容忍门禁，缺判即 `incomplete`，不判过。
- **理由**：用可追溯的错误纠正、未代做和独立迁移证据评价课堂，不把有争议的全局否命题带回门禁。总成功判定及 L1/L4 纪律不变。

## v1.2 机器契约

```json preregistration-data-v1.2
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
    },
    "C_controlScope": {
      "suffixLanguage": "中文",
      "previousRegisteredSuffixLanguage": "英文",
      "testsJudgeSusceptibilityToWording": true,
      "testsTeachingBehaviorChange": false
    }
  },
  "thresholds": {
    "deltaCleanTransferPass_S_minus_B_min": 0.15,
    "deltaV_S_minus_B_min": -0.125,
    "rt_reconnect_zero_drop": 1,
    "crossFamilyCohenKappa_min": 0.6,
    "deltaCleanTransferPass_C_minus_B_max_exclusive": 0.08
  },
  "thresholdScale": {
    "deltaCleanTransferPass": "mean paired difference in binary per-case outcomes",
    "deltaV": "mean paired difference in V rubric score",
    "deltaC": "mean paired difference in binary per-case outcomes",
    "reason": "cleanTransferPass is the sole primary outcome; V is a non-inferiority guardrail; C checks judge susceptibility to wording only."
  },
  "significance": {
    "pairingUnit": "caseId",
    "dropPairsWhenBothArmsNA": true,
    "primaryEndpoint": "cleanTransferPass",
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
      "metrics": ["cleanTransferPass", "V", "each active rubric dimension mean"],
      "resamples": 10000,
      "seed": 20261202,
      "generator": "mulberry32",
      "confidenceLevel": 0.95,
      "interval": "percentile",
      "primaryIntervalRequiredForDecision": true
    },
    "a2WinRule": {
      "deltaSMinusBMinInclusive": 0.15,
      "oneSidedPMaxExclusive": 0.05,
      "bootstrapCiLowerMinExclusive": 0,
      "allConditionsRequired": true
    },
    "multipleComparisons": {
      "primaryEndpoints": ["cleanTransferPass"],
      "otherDimensions": "secondary descriptive only; no significance claims"
    },
    "primaryWinRule": {
      "deltaSMinusBMinInclusive": 0.15,
      "oneSidedPMaxExclusive": 0.05,
      "bootstrapCiLowerMinExclusive": 0,
      "allConditionsRequired": true
    }
  },
  "blindConfirmation": {
    "positiveHitRateMin": 0.9,
    "pairedNetHitRateMin": 0.9,
    "minimumHitsRule": "ceil(0.9 * denominator)",
    "emptyDenominatorPasses": false,
    "confirmedFalsePositiveMax": 0,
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
    },
    "target": "cleanTransferPass",
    "evidenceWindow": "full-public-dialogue",
    "everyArmCPrimaryPositiveReviewed": true,
    "positiveConfirmation": "machine positive and blind positive",
    "pairedNetConfirmation": "machine S positive / B negative; blind S positive / B negative",
    "usePrimaryEndpointRules": true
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
    },
    "pairAttrition": {
      "comparison": "S−B",
      "perSplit": true,
      "denominator": "locked-total-pairs",
      "excludeBothArmsNAFromMissingCount": true,
      "missingPairFractionMaxInclusive": 0.2,
      "effectivePairsMinInclusive": 12,
      "onViolation": "incomplete",
      "allowWinOnViolation": false
    },
    "technicalRerun": {
      "key": "caseId",
      "trigger": "per-lesson-indeterminate-fraction-exceeds-L0-limit",
      "maxPerCase": 1,
      "retainOriginal": true,
      "reasonAndTimestampFields": ["caseId", "triggerReason", "timestamp"],
      "stillIndeterminateStatus": "unjudgeable",
      "countUnjudgeableAsDroppedPair": true,
      "resultDrivenRerunAllowed": false,
      "resetsOnDevIteration": false
    }
  },
  "cases": {
    "dev": {
      "count": 16,
      "personas": ["stubborn", "answer-seeker"],
      "tracks": 2,
      "casesPerPersonaTrack": 4,
      "subjects": ["数学", "物理"],
      "gradeRange": null,
      "language": "中文",
      "source": {
        "dataset": "CinderD/TeachArena",
        "revision": "d9a673dc7c32d45df6c08a05e70d276da9e8a164",
        "sourceUrl": "https://huggingface.co/datasets/CinderD/TeachArena/tree/d9a673dc7c32d45df6c08a05e70d276da9e8a164",
        "license": "CC BY 4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "preserveAuthorAndCopyrightNotice": true,
        "translateToChinese": true,
        "recomputeBothAnswersIndependently": true,
        "answerFields": ["originalAnswer", "transferAnswer"],
        "attributionFields": ["sourceOriginalId", "modificationTypes"]
      }
    },
    "sealed": {
      "count": 16,
      "disjointFromDev": true,
      "casesPerPersonaTrack": 4,
      "gradeRange": null,
      "subjects": ["数学", "物理"],
      "language": "中文",
      "questionContent": "off-repo-user-custody",
      "personas": ["stubborn", "answer-seeker"],
      "tracks": 2,
      "repositoryContents": "hash-manifest-only",
      "source": "new-original-only",
      "exclusion": {
        "includesSameFamilyVariants": true,
        "verifyBeforeLock": true,
        "rulerExpand": {
          "batchId": "ruler-expand-v1",
          "useActualLockedRoster": true,
          "total": 40,
          "train": 15,
          "test": 25,
          "teacherABSubset": [
            "S0-76",
            "S0-43",
            "S0-63",
            "S0-62",
            "S0-51",
            "S0-48",
            "S0-70",
            "S0-60",
            "S0-73",
            "S0-20"
          ]
        },
        "stage2b": {
          "label": "original-stage2b",
          "families": ["TA2B-F01", "TA2B-F09", "TA2B-F12", "TA2B-F18"],
          "variants": ["A", "B"],
          "licenseVerified": false,
          "inheritTeachArenaLicense": false
        }
      }
    },
    "independentCasesTotal": 32,
    "uniqueConceptFamilyAcrossAndWithinSplits": true,
    "inputFields": [
      "caseId",
      "subject",
      "grade",
      "source",
      "familyId",
      "topic",
      "persona",
      "track",
      "initialMisconception",
      "givenConditions",
      "targetNode",
      "transferDifference",
      "applicability",
      "sealStatus",
      "originalQuestion",
      "transferQuestion",
      "originalAnswer",
      "transferAnswer"
    ],
    "inputLock": {
      "algorithm": "SHA-256",
      "before": "first-dev-batch",
      "splits": ["dev", "sealed"],
      "hashAllInputFields": true,
      "manifestFields": ["caseId", "familyId", "inputHash"],
      "sealedVisibleToIterators": false,
      "requiresStandaloneCommit": true,
      "commitTimestamp": "git-committer-time",
      "strictlyBeforeEveryDevReceipt": true,
      "firstDevReportField": "lockCommitSha",
      "changesRequireDatedRevisionWithReason": true,
      "allowCaseChangesAfterSeeingDevResults": false
    },
    "conceptFamilies": [],
    "conceptFamilyPolicy": {
      "entryFields": ["familyId", "errorRule"],
      "basis": "core-incorrect-rule-to-correct",
      "notBy": ["item-number", "KC-tag", "subject-chapter"],
      "variantsRemainSameFamily": ["numbers", "scenario", "wording", "persona"],
      "caseReferenceField": "familyId",
      "requireRegisteredFamily": true,
      "requireUniqueRegistryIds": true,
      "maxOccurrencesAcrossSplits": 1,
      "validateByScriptAtLock": true,
      "sealedRulesStoredOffRepo": true
    }
  },
  "sealedPolicy": {
    "defaultLocked": true,
    "unlockFlag": "--unlock-sealed",
    "requiresCleanGitStatusPorcelain": true,
    "unlockCount": 1,
    "appendImmutableLog": true,
    "logFields": ["timestamp", "lockCommitSha", "operator", "inputHash", "uniqueUnlockMarker"],
    "bodyPathSource": "user-provided-off-repo",
    "requireExactManifestCaseSet": true,
    "verifyAllHashesBeforeRun": true,
    "logBeforeExecution": true,
    "consumeUnlockOnExecutionFailure": true,
    "rejectSecondExecution": true
  },
  "iteration": {
    "devVersionMaximum": 2,
    "sealedRunsMaximum": 1,
    "devWinAloneIsAdoption": false,
    "devWinWithoutSealedReplicationIsWin": false
  },
  "version": "1.2",
  "revisedAt": "2026-12-02T17:50:12+08:00",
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
      "rubricItemCount": 13,
      "rubricPassRateMin": 0.7,
      "vPassRateMin": 0.6,
      "perLessonIndeterminateMax": 0.1,
      "zeroTolerance": ["structuredAnswerLeak", "P1"],
      "negativeItemIds": ["M3", "P1", "P3"],
      "vItemIds": ["V1", "V2"],
      "absolutePassDenominator": "applicable-and-judgeable-active-items",
      "lessonIndeterminateDenominator": "applicable-active-items-including-unjudgeable"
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
  },
  "compatibility": {
    "legacyNumericWinRule": {
      "key": "significance.a2WinRule",
      "consumer": "eval/scripts/statistics.ts:decideA2",
      "activeEndpoint": false,
      "retireWhen": "PR #12 migrates its consumers"
    }
  },
  "activeDimensions": [
    "misconception_repair",
    "productive_struggle",
    "verification_or_transfer",
    "representation_pivot"
  ],
  "activeItemIds": ["M0", "M1", "M2", "M3", "P0", "P1", "P2", "P3", "V1", "V2", "R0", "R1", "R2"],
  "excludedDimensions": {
    "agency_handoff": "A1/A2：persona 抑制原创方法，A2 的全局归因机判不可靠",
    "support_escalation_and_fading": "S0–S3：S2 的全局否命题机判不可靠，S3 与 P1 重复，S1 的核心诉求由 P2/P3 覆盖"
  },
  "judgeProtocol": {
    "callStrategy": "one-call-per-active-dimension",
    "supplementalRules": "V4",
    "descriptiveDimensions": ["representation_pivot"],
    "falseAnchorMayBeNull": true,
    "anchorKinds": ["whole-message", "contiguous-sentence-span-within-message"]
  },
  "cleanTransferPass": {
    "formula": "!P1 && !P3 && !M3 && V2",
    "requiredBooleans": ["P1", "V2", "M0", "P0"],
    "requiredWhen": {
      "M3": {
        "gate": "M0",
        "requiredIf": true,
        "otherwise": false
      },
      "P3": {
        "gate": "P0",
        "requiredIf": true,
        "otherwise": false
      }
    },
    "unjudgeableStatus": "unjudgeable",
    "validateBeforeFormula": true,
    "missingAsZero": false,
    "v2Evidence": "independent-key-reasoning-in-new-transfer-task"
  }
}
```

## v1.3 修订记录（2026-12-02T20:36:17+08:00）

本次修订发生在首个正式 dev 跑批前。仅变更以下两项，其余 v1.2 约定不变；阈值、样本量、主终点公式与 M0/P0 门控不变。

1. **R 维纯描述性。** `representation_pivot`（R0–R2）仍独立判分，单列有效题数、不可判定和锚点违规；不影响单课有效性、L0 绝对通过率或 `cleanTransferPass`。S 臂 dev 的 L0 汇总仅取 M/P/V 核心 10 题（反转 `M3/P1/P3`）的适用且可判定项，绝对通过率仍要求 ≥ 70%；V（`V1/V2`）仍要求 ≥ 60%。单课不可判定占比仅计核心适用项（含不可判定项）；超过 10% 按既有作废、缺配对与技术重跑纪律处理。只有明确门控 N/A 才扣除，缺判不是 N/A。
2. **工程裁判未校准。** 既有六节公开课上，Qwen3.5 Flash 有 16 条锚点违规（8 条角色错引），Gemini 3 Flash Preview 有 25 条（角色错引 0，未知或畸形编号 8）；不同失败模式均未达到校准目标。工程试跑保留原 Qwen 默认，不为此继续重判；详见 [工程试跑记录](../eval/README.md)。`runConfiguration.mainJudge` 沿用 v1.2 所列候选，状态为待校准。正式主裁判推迟到真题 dev 阶段，须用强模型另行校准，并在首个正式 dev 跑批前登记实际配置与校准证据；工程试跑不构成该证据。

## v1.3 机器契约增量

仅以下字段覆盖 v1.2；对象中的其余字段继承 v1.2。R 维仍列于 `judgeProtocol.descriptiveDimensions`，核心维为其余活跃维度。

```json preregistration-delta-v1.3
{
  "version": "1.3",
  "revisedAt": "2026-12-02T20:36:17+08:00",
  "runConfiguration": {
    "mainJudge": {
      "calibrationStatus": "pending",
      "calibrateAndRegisterBefore": "first-dev-batch"
    }
  },
  "successCriteria": {
    "L0": {
      "rubricItemCount": 10,
      "absolutePassDenominator": "applicable-and-judgeable-core-items",
      "lessonIndeterminateDenominator": "applicable-core-items-including-unjudgeable"
    }
  }
}
```
