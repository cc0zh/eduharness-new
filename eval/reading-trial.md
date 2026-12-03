# 工程试跑：自述先于迁移

**ENGINEERING TRIAL — NOT A PREREGISTERED RUN**。本入口只上课，不调用裁判。预登记角色与常规试跑入口不变。

## 运行边界

- S/B/C 共用 `ask_rule`：必须在 teach 阶段单独调用且不夹带正文；公开问题由运行时生成。它等待一条新的普通学生消息，不写入 S 专有的答案承诺表。之后只有在该学生轮次内、针对新候选回答，才可记录 `ruleExpressed`。没有接受的自述，运行时不开放板书、不进 practice、不准 `pose_problem`。自述与检查、迁移用同一核心节点；原有 S 与 B/C 的检查证据差异保留。
- 规范化用 Unicode NFKC、小写化、保留字母/数字/符号。按学生字符三元组位置计数（重复位置也计数）：学生三元组出现在某一老师发言中的位置数除以学生全部三元组位置数。保存上一条老师发言分值及所有此前老师发言中的最高分；最高分 ≥ 0.40 拒绝，少于 8 个规范化字符也不能成为候选。拒绝可重问，不能通过 `ruleExpressed` 覆盖。
- 锁住的是正式公开板书、固定自述题、进入迁移的动作，以及定义内的字面复述。自由对话和教学题干仍是自然语言，可能含提前概括或语义改写；低字面重叠不证明独立理解。候选是否属于正确可复用规律，由教师用结构化判断提交。
- 读课试跑使用 v1 主题、开场和迁移素材，师生均用原 `deepseek-flash`，学生换为工程专用 persona，最多 20 轮（常规入口仍为 14）。迁移答复提交后仍在该教师运行结束时停课。HTTP/端点错误停止，不刷新配置、重跑或挑选四课。用量不足以证明实付账单；缺失用量保留为账本预留，不当作账单。

## 重现产物

```sh
pnpm --filter @eduharness/server build:eval
node apps/server/dist/run-reading.js <v1-reading-dir>
node eval/scripts/render-reading.mjs <new-reading-dir>
node eval/scripts/compare-rule-readings.mjs <v1-reading-dir> <new-reading-dir> <annotations.json>
```

统计使用完整的公开编号教师发言。字符数含标点和空白；问号同时数 `?` 和 `？`。v1 自述用阅读稿编号标注；v2 自述、拦截与阶段来自运行时。同一算法重算前一发言的重叠，并与 v2 运行时值核对。

`annotations.json` 分 `old`/`new`，各以 `caseId` 为键。每课有 `boundary` 与 `parts`；v1 另有 `ruleAnswerId`。这两类需要阅读者做语义标注，不用模型判分：

- `boundary` 元素为 `{id, chain, condition, excerpt}`。同时满足：教师要求一个具体预测、有学生接续、属于同一判断规则，同一个决定性条件朝等值、阈值、零或极端方向推进。只计迁移题之前；单轮多小问不拆计，更换变量、重复同一条件、中断解释或自述都断链。`excerpt` 必须是该老师发言的原文。程序从相邻同链且条件不同的编号计算最长轮数；语义标签仍可凭编号复核。
- `parts` 元素为 `{task, excerpt}`。按实际上屏题面列任务；学生提出自己的结果、判断或尝试即覆盖该任务，不看正误；仅复述题目、索要提示或跳过，用 `null`。实际回复无任务尝试记 `no_attempt`，覆盖了一部分记 `partial`，全部覆盖记 `complete`。没有迁移回复时用空数组。程序核对每个引用确实在该迁移回复中，再计算覆盖。
