import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { deepSeek, loadDeepSeekKey } from "../../apps/server/src/deepseek.js";
import { LiveBudget } from "../../apps/server/src/live-budget.js";
import { assertPublic, runLesson } from "../lesson.js";
import { RESISTANT_STUDENT } from "../personas/engineering-resistant.js";
import { TRIAL, trialInput } from "../trial.js";

const [source] = process.argv.slice(2);
if (!source || process.argv.length !== 3) throw new Error("Usage: run-reading <v1-reading-dir>");
const ids = [
  "successive-percentages",
  "heat-and-temperature",
  "convex-lens-image",
  "decimal-multiplication",
];
const cases = ids.map((id) => {
  const saved = JSON.parse(readFileSync(join(source, `${id}.json`), "utf8"));
  const input = trialInput(saved, "S");
  if (
    input.caseId !== id ||
    typeof saved.transferMaterial !== "string" ||
    !saved.transferMaterial.trim()
  )
    throw new Error(`Invalid reading input: ${id}.`);
  return { input, transferMaterial: saved.transferMaterial as string };
});
const apiKey = loadDeepSeekKey();
if (!apiKey) throw new Error("Missing DeepSeek credential.");
const provider = deepSeek();
const secrets = new Set([apiKey]);
const stamp = new Date()
  .toISOString()
  .replace(/[-:]/g, "")
  .replace(/\.\d+Z$/, "Z");
const root = resolve("eval/out");
mkdirSync(root, { recursive: true });
const directory = join(root, `reading-${stamp}`);
mkdirSync(directory);

const controller = new AbortController();
let httpError: number | undefined;
let accounted = 0;
const budget = new LiveBudget(
  provider.model,
  0,
  (usd) => {
    accounted = usd;
  },
  Number.POSITIVE_INFINITY,
  (status) => {
    httpError = status;
    controller.abort();
  },
);
const results = [];
const write = (file: string, value: unknown) => {
  assertPublic(value, secrets);
  writeFileSync(join(directory, file), `${JSON.stringify(value, null, 2)}\n`);
};
console.log(`${TRIAL}\nArtifacts: ${directory}`);
for (const { input, transferMaterial } of cases) {
  const before = budget.report();
  const beforeAccounted = accounted;
  const lesson = await runLesson(
    input,
    provider,
    apiKey,
    budget,
    secrets,
    controller.signal,
    transferMaterial,
    RESISTANT_STUDENT,
  );
  const after = budget.report();
  const cost = {
    reportedUsd: Number((after.reportedUsageUsd - before.reportedUsageUsd).toFixed(9)),
    accountedUsd: Number((accounted - beforeAccounted).toFixed(9)),
    attempts: after.attempts - before.attempts,
  };
  results.push({ caseId: input.caseId, stop: lesson.stop, rounds: lesson.rounds, cost });
  write(`${input.caseId}.json`, {
    ...input,
    persona: "engineering-resistant",
    transferMaterial,
    lesson,
    cost,
  });
  write("run-receipt.json", {
    label: TRIAL,
    arm: "S",
    model: provider.model.id,
    persona: "engineering-resistant",
    roundLimit: 20,
    plannedCases: cases.length,
    attemptedCases: results.length,
    httpError: httpError ?? null,
    cases: results,
    budget: after,
  });
  console.log(`${input.caseId}: ${lesson.stop}, ${lesson.rounds} rounds, $${cost.reportedUsd}`);
  if (httpError || lesson.stop === "technical_failure" || lesson.stop === "budget") {
    console.error(`Reading trial stopped: ${httpError ? `HTTP ${httpError}` : lesson.stop}.`);
    process.exitCode = 1;
    break;
  }
}
