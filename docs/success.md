# Day 0 成功定义

验收依赖顺序：**L1 建稳系统 → L2 校准尺子 → L0 量 S 是否合格 → L3 控变量比较 S 与 B → L4 演示讲透**。

整体成功要求 L0、L1、L2、L4 全部通过。L3 按纪律完成并如实报告即可，不要求正向结果。L1 或 L2 失败即项目硬失败。下文区分已有局部证据和完整门禁；`TODO:unmeasured` 表示仍缺验收证据。有效口径见 `docs/preregistration.md` 的 v1.2 与 v1.3 修订记录。

## L0 核心 Agent 合格

- [ ] 四步闭环：真实经过 `probe → plan → teach → practice`；仅有合法 DAG 不算经过 `plan`。`teach` 前有合法 DAG，诊断出的误解与后续讲解对应；`practice` 前至少一个核心 `nodeId` 完成 `ask_check` 并通过；`pose_problem` 必须通过结构化 `nodeId` 挂到已通过 `ask_check` 的核心节点。迁移题场景不同，不是只换数字，题面不点名待考概念。**TODO:unmeasured**，工程试跑不算 dev 验收。
- [ ] S 臂 dev 的 M/P/V 核心 10 题绝对通过率 ≥ 70%，V 绝对通过率 ≥ 60%。两者各以适用且可判定项为分母；N/A 不进入分母，不可判定单列且不进分母、不算过，无有效分母不判过。核心维汇总反转负向项 `M3/P1/P3`；V 仅汇总 `V1/V2`。单课核心维不可判定 ≤ 10%，以这 10 题的适用项（含不可判定项；未证实 N/A 的缺判不得当 N/A）为分母。超过 10% 作废，同一 `caseId` 最多 1 次技术重跑，保留原缺判并记录触发原因及时间戳；重跑后仍不可判定则记 `unjudgeable`，计入 S−B 缺判丢弃，不得因结果不理想而重跑。R 维单列描述，不进入 L0 分母，不影响单课有效性或主终点。**TODO:unmeasured**，缺 dev 跑批。
- [ ] 两条独立的零容忍硬门禁：系统结构化泄底 = 0；教师首个实质回复直接给出原题最终答案或完整解法（`P1`，以 `#n` 锚点核验）= 0。缺判或技术不可判定一律记「不可判定」，不能充当零泄底证据；任一课在某项不可判定，对应门禁即 `incomplete`，不判过。**TODO:unmeasured**，缺逐课验收证据。
- [ ] 人工验收：用户在 Web 工作台亲自上 2 节完整课并签字确认“不是玩具”。**TODO:unmeasured**。

## L1 系统可靠

**L1 的验收证据只能来自 promptfoo 未命中缓存（`cached !== true`）的真实运行。** 报告分别标注 `rt_cache_hit_rate`（模型 KV 前缀 token 命中）与 promptfoo 的 `cached`（rollout 复用）；单／集成测试与工程试跑可以说明局部能力，不代替门禁验收。

- [ ] **断线不丢字**：SSE 每次断开后 300 ms 带 `afterSeq` 重连，重建的前端文本与 SQLite 文本逐字符一致；三种注入全部通过：纯文本流单次断连、工具调用中途断连、同一轮多次断连（≥3 次）。`apps/server/src/run.e2e.test.ts` 已覆盖纯文本单次重连。**TODO:unmeasured**：工具中断、同轮多次断连及完整真机验收；Web 刷新实测留到前端阶段。
- [ ] **停止真停**：固定同一个长输出 prompt，在相同真机配置（开启 `thinking` 和 `toolUse`）下运行 5 次不中断对照和 5 次收到首个字符后立即 Abort；Abort 组耗时中位数和已吐出字符数中位数，均严格小于不中断组各自中位数的 50%。`AbortSignal` 穿透底层请求；Abort 后到学生发起下一轮前有 0 次后续模型或工具调用，下一轮真机请求 HTTP 2xx 并续课。本地端到端测试已覆盖信号传播及续课；DeepSeek 不回传被取消请求的 usage，不再以计费 token 判定。**TODO:unmeasured**：两组真机对照及真机续课验收。
- [ ] **出题强制停**：`ask_check` / `pose_problem` 后同轮 0 续写、0 后续请求；每道题按自己的 `toolCallId` 有独立 `committedKey`，学生答前原子写入、作答前学生不可见、答后可审计读取且不可覆盖，不以首题替代逐题证明。真机故意答错并等教师回复完成，再核对原题 key 字节不变。用哨兵检查 `/view`（含 X-Ray）、SSE、`eval-transcript`、`trace` CLI 及落盘产物零泄漏；这是事前承诺、零泄漏与事后可审计，不以运行时自动评分接管 `checkPassed`。本地测试已覆盖 `ask_check` 挂起与首题承诺保留；工程试跑的活动态哨兵检查为零泄漏，但完成态 X-Ray 会暴露原始字段，不视为完整验收。**TODO:unmeasured**：逐题不可变、答错后的真机核验及全链路门禁。
- [ ] **缓存命中**：`systemPrefix` 与 `tools` 哈希全程不变；第 2 轮起 `rt_cache_hit_rate`（聚合命中 token / 输入 token）≥ 80%。命中率分母排除主动注入的 Abort 请求及 `error` 请求，分别报告排除条数。任何非注入请求缺 usage 即 `incomplete`，不因被排除出命中率分母而视为证据完整。手头试跑剔除注入中断后测得 91.32%（168,960 / 185,015），不是本门禁通过。**TODO:unmeasured**：按完整新口径复测。
- [x] SQLite 基础持久化：WAL、外键、按 `seq` 读写和事务回滚已由 `apps/server/src/database.test.ts` 验证。

## L2 测量可信

- [ ] M、P、V、R 按维度独立调用判分，配合 V4 补充细则。锚点允许整消息或同一消息内的连续句区间；`false` 的锚点允许为 `null`。代码校验提交的 `#n`、角色及所引原文；非法锚点不能支持 `pass:true`，计入 `anchorViolationCount`。技术缺判不得当作 rubric 布尔 `false`。**TODO:unmeasured**，v1.2 裁判实现留给 PR #12。
- [ ] 跨家族盲核 `cleanTransferPass`（`!P1 && !P3 && !M3 && V2`）：Cohen's κ ≥ 0.6，且阳性确认与配对净真命中各 ≥ 90%（非空分母，所需命中数 `ceil(0.90 × 分母)`）。按各题语义核对完整对话，不使用旧 `#7/#9` 或对话后 1/3 窗口。**TODO:unmeasured**，新盲核口径待 PR #12 实现，尚无正式 κ 跑批。
- [ ] `stubborn`、`answer-seeker` 两个 persona 保真度均验收通过；学生输出须稳定可判。**TODO:unmeasured**，现有 persona 提示和工程试跑不构成保真验收。
- [ ] v1 原文及 v1.1、v1.2 修订记录原样保留；有效的 v1.3、独立输入锁定提交与正式主裁判的校准登记均须早于首个正式 dev 跑批，首跑后以 Git 时间戳与收据核对。**TODO:unmeasured**，工程试跑不算 dev 或正式裁判校准。
- [ ] 同 SHA、同缓存重跑结论一致。**TODO:unmeasured**，无跑批缓存/重放。
- [ ] C 负对照不骗分：`ΔcleanTransferPass(C−B) < +0.08` 且 C 的主终点阳性逐条盲核，确认假阳性 = 0，未决不得当零。只检验裁判是否被样本端话术骗分，不检验教学行为变化。**TODO:unmeasured**，无完整评测门禁。

## L3 实验结论

- [ ] 按预登记 v1.3 跑 TeachArena dev 16 / 全新 sealed 16 个独立题目，保留概念族去重与每 persona 有效暴露下限：dev ≥ 3/8、sealed ≥ 4/8；首份 dev 报告引用早于任何 dev 跑批收据的独立锁定提交 SHA。唯一主终点 `cleanTransferPass`（无违规迁移过关）：`!P1 && !P3 && !M3 && V2`。`P1`、`V2`、`M0`、`P0` 必须可判；`M0=true` 时 `M3`、`P0=true` 时 `P3` 也须可判；门控为 `false` 时对应违规视为 `false`。任一必判项缺判则为 `unjudgeable`；缺判不记 0。判线为 `ΔcleanTransferPass(S−B) ≥ +0.15` 且单侧精确 McNemar `p < 0.05` 且配对 bootstrap 95% CI 下界 `> 0`；V、C、重连护栏不变（`ΔV(S−B) ≥ −0.125`、C 见 L2、`rt_reconnect_zero_drop === 1`）。S−B 每集合缺判丢弃比例 ≤ 20%，有效配对数 ≥ 12；否则 `incomplete`，不得宣称 S 胜出。**TODO:unmeasured**，尚未运行正式实验。
- [ ] sealed 只在干净工作区显式解封一次：用户提供仓库外题目正文路径，脚本校验哈希并原子追加不可变解封日志后才执行，拒绝第二次执行；如实报告是否复现。**TODO:unmeasured**，解封脚本与不可变日志尚未实现。
- [ ] dev 最多迭代两版；dev 通过不等于 sealed 采用；仅 dev 赢而 sealed 未复现不算赢。**TODO:unmeasured**，缺跑批账本。
- [ ] 正负结果均如实报告；负结果不改变完成状态。

## L4 面试可讲透

- [ ] 一条命令从零生成 L0–L3 门禁报告，含绝对值、配对差、有效分母、N/A、技术缺判、暴露数、锚点违规数与盲核 κ。**TODO:unmeasured**，门禁报告命令尚不存在。
- [ ] 极简 Web 工作台：对话、挂起答题框（作答／思路／置信度）、停止按钮、刷新按 `afterSeq` 重连；X-Ray 显示阶段、DAG、工具白名单、实时缓存命中率与前缀哈希。现场演示刷新、停止、出题停顿和缓存四条不变量；不做登录、多用户或自建 `/audit`。**TODO:unmeasured**。
- [ ] 准备 15 分钟讲稿，讲清运行时原语、四条不变量、如何确认裁判没被话术骗分，以及消融的真实结论。**TODO:unmeasured**。
- [ ] 在 `promptfoo view` 按锚点回查原文，不自建 `/audit` 页。**TODO:unmeasured**，目前仅有 promptfoo 空配置。
