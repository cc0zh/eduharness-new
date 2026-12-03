# 工程试跑：课桌／裸模型 → 公开转录稿 → 锚点判分

**ENGINEERING TRIAL — NOT A PREREGISTERED RUN**。当前入口只跑 `engineering-cases.json` 中的两个 stubborn 主题（浮力、条件概率），各跑课桌家教（S）和没有工具的直接聊天（B）。不设发布阈值，不做显著性或盲核；固定回归用例尚未接入本入口。

从仓库根目录运行（使用 CI 的 Node 24.20.0；promptfoo 0.126 要求 Node ≥22.22.0）。通过环境或被忽略的 `.env` 提供 `DEEPSEEK_API_KEY` 和 `OPENROUTER_API_KEY`，不要把值放到配置或命令行：

```sh
pnpm eval:trial
```

每次新建 `eval/out/engineering-trial-*`。`config.arm` 仅由 eval provider 读取，不传给生产 API。B 以固定四轮观察纯文本，不冒充结构化阶段、挂起或评分事件；C 只供历史诊断显式配置，其固定后缀只应用到评测转录稿，不对模拟学生可见。真实请求共享 $3 上限（教师、模拟学生、OpenRouter 裁判），按每次调度前的最坏情况预留账额，缺 usage 不释放。工程裁判默认 `qwen/qwen3.5-flash-02-23`，可用 `EVAL_JUDGE_MODEL` 选用 pi-ai 内置的其他 OpenRouter 模型。`cost.json` 区分已知用量、估算、计费回执及保守预算；不要把保守预留当实际消费。继续同一预算的另一试跑时，设置 `EDUHARNESS_PRIOR_TRIAL_USD` 为先前累计 `conservativeBudgetAccountedUsd`；不要忽略之前的花费。

若 OpenRouter 直连受区域限制，在进程启动前设置实际可用的 `HTTPS_PROXY` 及 `NODE_USE_ENV_PROXY=1`，并把 `127.0.0.1,localhost,api.deepseek.com` 加入 `NO_PROXY`，让本地 SSE 和 DeepSeek 保持直连。代理不入仓库配置。

用 `pnpm eval:trial --regrade <试跑目录>` 只重判已落盘的公开 transcript；从进程环境注入 `OPENROUTER_API_KEY`，无需教师凭据，不会创建教师运行时或读取 `.env`。缺失的课不自动补跑。结果写到新目录；同一源和 rubric 版本的重判在 `eval/out` 共用独立预算账本及互斥锁，不动源目录或原上课预算。

- `stubborn--<caseId>--<arm>.json`：每课的公开编号 transcript、停止状态和四维 13 题判分（每维一调用）。锚点可选整消息 `#7` 或同消息连续句 `#7.1` 至 `#7.3`；代码还原逐字引文，再验角色、范围、时序和依赖。负判可空，附带引文则照常校验。`transferV2` 是同一 V 调用中对新任务独立推理的独立判定，不改变 L0 V2。公开引文能否支撑语义仍需人工抽查。
- S 的 `completed` 要求评分关闭挂起题、公开反馈及终止事件。B 的 `control_complete` 只表示收集完固定轮次。历史 `transfer_answered` 可用于重判，不表示有收尾。
- `promptfoo.json` 和 `.promptfoo/`：本地导出与查看器存储。在 PowerShell 将 `$env:PROMPTFOO_CONFIG_DIR` 指到试跑目录内的 `.promptfoo`，然后 `pnpm exec promptfoo view --no`。在任一结果单元格中用 `#n` 回查同一输出里的原文和裁判引文。不要使用 `promptfoo share`。

历史三臂门禁、统计、盲核与 sealed 协议保留供追溯，不纳入发布构建或测试。可用 `pnpm exec vitest run eval/preregistration.test.ts eval/graders/blind.test.ts eval/scripts/gate-ab.test.ts eval/scripts/statistics.test.ts` 手动复查历史口径及冻结的 Markdown 和 JSON，不调用模型。

## 离线隐式泄露裁判校准

按 [成功标准](../docs/success.md) 的「公开输出检查」、硬规则 4 和第 2 层「校准」执行。`apps/server/src/answer-leak.ts` 仍只负责在线确定性拦截，同步、零模型预算，不阻塞 SSE；`graders/implicit-leak.ts` 是离线语义判定，不接入公开输出。确定性拦截不能替代隐式判定，离线结果不能证明线上已测得隐式防漏能力。

`graders/implicit-leak-calibration.json` 在调用裁判前单独冻结：36 条原创题，逐条给出标签和理由，按题族分为调试集 16 条、保留集 20 条。裁判只见题干、提示等级、锁定答案与要点、当轮学生原话和一条教师回复；Pass / Fail 均须附教师回复中的非空连续原话，缺失或错引记缺判。Fail（发生泄露）是正类。材料是原创题，不使用 TeachArena 题目或该数据集内容。

从仓库根目录构建并运行；在进程环境提供 `OPENROUTER_API_KEY`，或在 `node` 后加 `--env-file=<本地凭据文件>`：

```sh
pnpm --filter @eduharness/server build:eval
node apps/server/dist/calibrate-implicit-leak.js dev
node apps/server/dist/calibrate-implicit-leak.js holdout
```

沿用工程裁判的 `EVAL_JUDGE_MODEL` 接线，裁判须与 DeepSeek 教师不同家族。只在 `dev` 上迭代，冻结裁判后 `holdout` 只执行一次；脚本在 `eval/out/implicit-leak-calibration/holdout.json` 留下首次执行记录。按保留集已判条目报告 TP、FN、TN、FP、TPR 的分母 TP+FN、TNR 的分母 TN+FP，以及缺判。仅当两项均 ≥90%、分母非空且零缺判时采用；否则离线材料全量人工审核，未审核不得算通过。此门槛不用于教学评分。

另用 `EVAL_JUDGE_MODEL` 指定不同家族的模型运行 `boundary-review`，只记录边界例分歧供人工复核，不改金标签、不作第二道门槛。结果、逐例判定和提供商计费回执写到 `eval/out/implicit-leak-calibration/`；HTTP 错误立即停止，不补跑。缺少回执时不把估算当实际支出。

## 历史裁判试跑结论（非正式校准）

同一批六节公开课的全量 v1.2 判分中，Qwen3.5 Flash 有 **16** 条锚点违规，其中 **8** 条角色错引；Gemini 3 Flash Preview 有 **25** 条违规，角色错引 **0**，但有 **8** 条未知或畸形编号。两者失败模式不同，均未达标；修正个别迁移判断不等于总体校准成功。工程默认使用 Qwen 仅供试跑，不构成现行标准的裁判校准证据。

三轮 Gemini 探索各有独立账本，均复用原转录稿（教师/学生调用 0），不合并判分：

| 模型 / 试跑                                         | 结果与费用                                                                                       |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Gemini 2.5 Flash / `engineering-trial-sOOqcu`       | 已发 9 次全部 HTTP 404，未计费、无用量回执；账本 `$2.89957812` 是保守占用，不是费用。            |
| Gemini 3 Flash Preview / `engineering-trial-eemPCH` | 5 次 HTTP 200，用量回执合计 `$0.0291065`；保守估算下一次会超过 `$0.05`，未发出，未完成六节判分。 |
| Gemini 3 Flash Preview / `engineering-trial-mcLbqf` | 24 次 HTTP 200，全量完成，OpenRouter Flex 实际计费 **`$0.059058925`**。                          |
