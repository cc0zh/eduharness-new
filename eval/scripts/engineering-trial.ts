import { spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { preregistration } from "../preregistration.js";
import { TRIAL } from "../trial.js";
import { createTrialDirectory, requireTrialDirectory } from "../trial-directory.js";

const launcher = process.env.npm_execpath;
if (!launcher) throw new Error("Start the engineering trial with pnpm eval:trial.");
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== "--regrade"))
  throw new Error("Usage: pnpm eval:trial [--regrade <engineering-trial-dir>]");
const source = args.length ? requireTrialDirectory(args[1]) : undefined;
if (source && !process.env.OPENROUTER_API_KEY?.trim())
  throw new Error("Regrade requires OPENROUTER_API_KEY injected into the process environment.");
const directory = createTrialDirectory();
const budgetFile = source
  ? resolve(source, "..", `${basename(source)}.v${preregistration.version}-regrade-budget.json`)
  : resolve(directory, "trial-budget.json");
const lock = `${budgetFile}.lock`;

function openBudgetLock(path: string) {
  try {
    return openSync(path, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  // Do not automatically unlink: an interrupted launcher may have left a
  // Promptfoo child still writing to the ledger, or another launch may race us.
  const contents = readFileSync(path, "utf8").trim();
  const pid = Number(contents);
  const recovery = `After confirming no trial or Promptfoo child is still running, remove only ${path} and retry. Preserve the budget ledger.`;
  if (!/^\d+$/.test(contents) || pid < 1 || pid > 0x7fffffff) {
    throw new Error(`Trial budget lock has no valid owner PID. ${recovery}`);
  }
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") {
      throw new Error(`Stale trial budget lock: PID ${pid} has exited. ${recovery}`);
    }
    throw new Error(`Cannot verify trial budget lock owner PID ${pid}: ${path}`, { cause: error });
  }
  throw new Error(`Trial budget is locked by running PID ${pid}: ${path}`);
}

const fd = openBudgetLock(lock);
try {
  try {
    writeFileSync(fd, `${process.pid}\n`);
  } finally {
    closeSync(fd);
  }
  const prior = Number(process.env.EDUHARNESS_PRIOR_TRIAL_USD ?? 0);
  const ledger = existsSync(budgetFile) ? JSON.parse(readFileSync(budgetFile, "utf8")) : undefined;
  if (ledger && (ledger.label !== TRIAL || !Number.isFinite(ledger.accountedUsd)))
    throw new Error("Invalid trial budget ledger.");
  const accountedUsd = Math.max(prior, ledger?.accountedUsd ?? 0);
  if (!Number.isFinite(prior) || prior < 0 || accountedUsd > 3)
    throw new Error("Invalid prior $3 budget accounting.");
  writeFileSync(budgetFile, `${JSON.stringify({ label: TRIAL, accountedUsd })}\n`);
  const configDir = resolve(directory, ".promptfoo");
  console.log(
    `${TRIAL}\n${source ? "Saved transcripts only; teaching disabled.\n" : ""}Artifacts: ${directory}`,
  );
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
        EDUHARNESS_TRIAL_LEDGER: budgetFile,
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
