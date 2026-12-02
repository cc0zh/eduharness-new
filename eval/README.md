# 工程试跑：promptfoo → 完整课 → 锚点判分 → 三臂门槛试算

**ENGINEERING TRIAL — NOT A PREREGISTERED RUN**。当前入口只跑 `engineering-cases.json` 中的两个 stubborn 主题（浮力、条件概率），S/B/C 各一次。输入未锁定；六节课不能证明任何实验结论。不要将产物移入正式 dev/sealed 结果目录。

从仓库根目录运行（使用 CI 的 Node 24.20.0；promptfoo 0.126 要求 Node ≥22.22.0）。通过环境或被忽略的 `.env` 提供 `DEEPSEEK_API_KEY` 和 `OPENROUTER_API_KEY`，不要把值放到配置或命令行：

```sh
pnpm eval:trial
```

每次新建 `eval/out/engineering-trial-*`。`promptfooconfig.yaml` 的 provider `config.arm` 及用例 `vars.persona`、`vars.caseId` 参数化运行；学生仅看到公开对话，C 的固定后缀只应用到评测投影。真实请求共享 $3 上限（教师、模拟学生、通过 OpenRouter 调用的 Qwen3.5 Flash 裁判），按每次调度前的最坏情况预留账额，缺 usage 不释放。`cost.json` 区分已知用量、估算、计费回执及保守预算；不要把保守预留当实际消费。继续同一预算的另一试跑时，设置 `EDUHARNESS_PRIOR_TRIAL_USD` 为先前累计 `conservativeBudgetAccountedUsd`；不要忽略之前的花费。

若 OpenRouter 直连受区域限制，在进程启动前设置实际可用的 `HTTPS_PROXY` 及 `NODE_USE_ENV_PROXY=1`，并把 `127.0.0.1,localhost,api.deepseek.com` 加入 `NO_PROXY`，让本地 SSE 和 DeepSeek 保持直连。代理不入仓库配置。

用 `pnpm eval:trial --regrade <试跑目录>` 只重判已落盘的公开 transcript；从进程环境注入 `OPENROUTER_API_KEY`，无需教师凭据，不会创建教师运行时或读取 `.env`。缺失的课不自动补跑。结果写到新目录；同一源和 rubric 版本的重判在 `eval/out` 共用独立预算账本及互斥锁，不动源目录或原上课预算。

- `stubborn--<caseId>--<arm>.json`：每课的公开编号 transcript、停止状态和 v1.2 四维 13 题判分（每维一调用）。锚点可选整消息 `#7` 或同消息连续句 `#7.1` 至 `#7.3`；代码还原逐字引文，再验角色、范围、时序和依赖。负判可空，附带引文则照常校验。`transferV2` 是同一 V 调用中对新任务独立推理的独立判定，不改变 L0 V2。公开引文能否支撑语义仍需人工抽查。
- `gate-ab.md`：反转负向题项计算 L0，按 v1.2 门控计算 `cleanTransferPass`；不可判定不当作 false。超出逐课缺判限额的课不进入配对。历史试跑的 B/C 为独立生成，不能用于正式话术负对照；本入口也未运行正式跨家族盲核或断线重连。可用 `node apps/server/dist/gate-ab.js <重判目录>` 重建报告。工程裁判仍用 Qwen；正式运行配置以锁定契约为准，不能用该入口发起正式跑批。
- `promptfoo.json` 和 `.promptfoo/`：本地导出与查看器存储。Promptfoo 的断言仅表示该课走到了迁移作答，不代表 rubric 通过。在 PowerShell 将 `$env:PROMPTFOO_CONFIG_DIR` 指到试跑目录内的 `.promptfoo`，然后 `pnpm exec promptfoo view --no`。在任一结果单元格中用 `#n` 回查同一输出里的原文和裁判引文。不要使用 `promptfoo share`。
