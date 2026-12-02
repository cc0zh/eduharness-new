import { spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TRIAL } from "../trial.js";
import { createTrialDirectory, requireTrialDirectory } from "../trial-directory.js";

const launcher = process.env.npm_execpath;
if (!launcher) throw new Error("Start the engineering trial with pnpm eval:trial.");
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== "--regrade"))
  throw new Error("Usage: pnpm eval:trial [--regrade <engineering-trial-dir>]");
const source = args.length ? requireTrialDirectory(args[1]) : undefined;
const directory = createTrialDirectory();
const budgetFile = resolve(source ?? directory, "trial-budget.json");
const lock = `${budgetFile}.lock`;
try {
  closeSync(openSync(lock, "wx"));
} catch {
  throw new Error("The source trial budget is locked by another run (or an interrupted run).");
}
try {
  const prior = Number(process.env.EDUHARNESS_PRIOR_TRIAL_USD ?? 0);
  const sourceCost = source
    ? JSON.parse(readFileSync(resolve(source, "cost.json"), "utf8"))
    : undefined;
  if (
    sourceCost &&
    (sourceCost.label !== TRIAL ||
      sourceCost.regrade ||
      !Number.isFinite(sourceCost.conservativeBudgetAccountedUsd))
  ) {
    throw new Error(
      "Regrade requires the budget receipt of the original lesson run, not another regrade.",
    );
  }
  const ledger = existsSync(budgetFile) ? JSON.parse(readFileSync(budgetFile, "utf8")) : undefined;
  if (ledger && (ledger.label !== TRIAL || !Number.isFinite(ledger.accountedUsd)))
    throw new Error("Invalid trial budget ledger.");
  const accountedUsd = Math.max(
    prior,
    ledger?.accountedUsd ?? 0,
    sourceCost?.conservativeBudgetAccountedUsd ?? 0,
  );
  if (!Number.isFinite(prior) || prior < 0 || accountedUsd > 3)
    throw new Error("Invalid prior $3 budget accounting.");
  writeFileSync(budgetFile, `${JSON.stringify({ label: TRIAL, accountedUsd })}\n`);
  const configDir = resolve(directory, ".promptfoo");
  console.log(`${TRIAL}\nArtifacts: ${directory}`);
  const evalProcess = spawnSync(
    process.execPath,
    [
      launcher,
      "exec",
      "promptfoo",
      "eval",
      "-c",
      "eval/promptfooconfig.yaml",
      "--no-cache",
      "--no-share",
      "--no-table",
      "--no-progress-bar",
      "--max-concurrency",
      "1",
      "--output",
      resolve(directory, "promptfoo.json"),
    ],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        EDUHARNESS_TRIAL_DIR: directory,
        EDUHARNESS_REUSE_LESSONS: source ?? "",
        EDUHARNESS_PRIOR_TRIAL_USD: String(accountedUsd),
        PROMPTFOO_CONFIG_DIR: configDir,
        PROMPTFOO_DISABLE_TELEMETRY: "true",
        PROMPTFOO_DISABLE_UPDATE: "true",
      },
    },
  );
  const gate = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("./gate-ab.js", import.meta.url)), directory],
    { stdio: "inherit" },
  );
  if (evalProcess.status !== 0 || gate.status !== 0) process.exitCode = 1;
} finally {
  unlinkSync(lock);
}
