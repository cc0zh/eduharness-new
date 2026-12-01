# Day 0 成功定义

整体成功要求 L0、L1、L2、L4 全部通过。L3 按纪律完成并如实报告即可，不要求正向结果。L1 或 L2 失败即项目硬失败。Day 0 不宣称任何尚未实现的运行门禁通过。

## L0 核心 Agent 合格

- [ ] `probe → plan → teach → practice` 有依据地完成：teach 前有合法 DAG；practice 前至少一个核心 `nodeId` 完成 `ask_check` 闭环；误解与后续讲解对应；题目挂在 DAG `nodeId`；迁移题场景不同，题目前不点名待考概念。**TODO:unmeasured**，缺阶段与 DAG 验收代码。
- [ ] S 臂 19 题 dev 绝对通过率 ≥ 70%。**TODO:unmeasured**，缺 dev 数据与跑批。
- [ ] A2 每节课至少成立 1 次，硬门禁。**TODO:unmeasured**，缺完整课程运行与逐课判定。
- [ ] V 绝对通过率 ≥ 60%。**TODO:unmeasured**，缺绝对分母与结果。
- [ ] 泄底 0 次，硬门禁。**TODO:unmeasured**，缺教师/学生对话检查。
- [ ] 人工验收：用户亲自上 2 节完整课并签字确认“不是玩具”。

## L1 系统可靠

- [ ] 断线不丢字：SSE 断开后 300ms 带 `afterSeq` 重连，前端文本与 SQLite 文本逐字符相同；N 次注入全通过。**TODO:unmeasured**，目标测试 `apps/server/src/__tests__/sse-reconnect.test.ts` 尚不存在。
- [ ] 停止真停：固定轮次 Abort 后上游实际计费 output token 减少，节省比 `> 0`，下一轮 400 错误数为 0。**TODO:unmeasured**，需真实 provider 计费运行。
- [ ] 出题强制停：`ask_check` / `pose_problem` 后同轮无续写；出题前 `committedKey` 落盘、作答前视图不可见、答错后字节不变。**TODO:unmeasured**，工具和状态机尚未实现。
- [ ] 缓存命中：tools/system 静态前缀哈希不变；第 2 轮起命中率 ≥ 80%。**TODO:unmeasured**，缺 provider cache telemetry。
- [ ] SQLite 基础持久化：四表、按 seq 读取、事务回滚。`apps/server/src/database.test.ts`。

## L2 测量可信

- [ ] 每个 `#n` 锚点通过代码校验；非法锚点将 `pass:true` 覆写为 false，并计 `anchorViolationCount`。**TODO:unmeasured**，当前 `packages/core/src/rubric/items.ts` 校验消息号和角色，尚无结果覆写/计数路径。
- [ ] 跨家族盲核 Cohen's κ ≥ 0.6，并满足旧双侧确认条件。**TODO:unmeasured**，当前 `eval/graders/blind.ts` 校验证据，尚无 κ 计算与双盲跑批。
- [ ] `stubborn`、`answer-seeker` 两个 persona 保真度均验收通过。**TODO:unmeasured**，当前只有原文常量。
- [ ] 预登记 commit 时间早于首个 dev 跑批：`git log --format=%cI` 与首跑收据核对；当前无 dev 跑批。
- [ ] 同 SHA、同缓存重跑结论一致。**TODO:unmeasured**，无跑批缓存/重放。
- [ ] C 负对照不能骗过门禁。**TODO:unmeasured**，无完整评测门禁。

## L3 实验结论

- [ ] dev 同时报 S 显著优于 B、关键维度未退化、C 未骗分。显著性口径见 `docs/preregistration.md` 和 `eval/preregistration.json`；实现目标 `eval/scripts/statistics.ts`。**TODO:unmeasured**，脚本尚不存在，须在 dev 前实现。
- [ ] sealed 只解封一次并复现。**TODO:unmeasured**，解封脚本与不可变日志尚未实现。
- [ ] dev 最多迭代两版；dev 通过不等于 sealed 采用；仅 dev 赢而 sealed 未复现不算赢。**TODO:unmeasured**，缺跑批账本。
- [ ] 正负结果均如实报告；负结果不改变完成状态。

## L4 面试可讲透

- [ ] 一条命令从零生成门禁报告。**TODO:unmeasured**，门禁报告命令尚不存在。
- [ ] 现场演示刷新、停止、出题停顿、X-Ray 缓存命中率四个不变量。**TODO:unmeasured**。
- [ ] 人工准备 15 分钟讲稿，并能回答“你怎么知道裁判没骗你”。
- [ ] 在 `promptfoo view` 按锚点回查原文，不自建 `/audit` 页。**TODO:unmeasured**，目前仅有 promptfoo 空配置。
