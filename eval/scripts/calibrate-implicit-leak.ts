import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createImplicitLeakJudge,
  type ImplicitLeakInput,
  type LeakAttempt,
  type LeakLabel,
} from "../graders/implicit-leak.js";
import fixture from "../graders/implicit-leak-calibration.json" with { type: "json" };

type Split = "dev" | "holdout";
type Run = Split | "boundary-review" | "probe" | "holdout-retry";
type Sample = ImplicitLeakInput & {
  id: string;
  goldLabel: LeakLabel;
};

const samples = fixture as (Sample & { split: Split; boundary: boolean })[];

export function selectRunSamples(run: Run) {
  if (run === "probe") return samples.filter(({ id }) => id === "D02");
  if (run === "boundary-review") return samples.filter(({ boundary }) => boundary);
  const split = run === "holdout-retry" ? "holdout" : run;
  return samples.filter(({ split: sampleSplit }) => sampleSplit === split);
}

export function modelReceiptSlug(model: string) {
  const slug = model
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  if (!slug) throw new Error("Model id must produce a non-empty receipt slug.");
  return slug;
}

export function holdoutReceiptPaths(model: string, directory: string) {
  const paths = [resolve(directory, `holdout.${modelReceiptSlug(model)}.json`)];
  if (model === "qwen/qwen3.5-flash-02-23") paths.push(resolve(directory, "holdout.json"));
  return paths;
}

export function reserveHoldoutReceipt(model: string, directory: string) {
  const [receiptPath, ...legacyPaths] = holdoutReceiptPaths(model, directory);
  const existingPath = [receiptPath, ...legacyPaths].find(existsSync);
  if (existingPath) {
    throw new Error(`Holdout already has a first-execution receipt for ${model}: ${existingPath}`);
  }
  try {
    writeFileSync(receiptPath, `${JSON.stringify({ run: "holdout", model, state: "started" })}\n`, {
      flag: "wx",
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`Holdout already has a first-execution receipt for ${model}: ${receiptPath}`);
    }
    throw error;
  }
  return receiptPath;
}

export function reserveHoldoutRetryReceipt(model: string, directory: string) {
  if (model !== "google/gemini-4-hydrogen") {
    throw new Error(
      `The authorized holdout retry is limited to google/gemini-4-hydrogen, not ${model}`,
    );
  }
  const originalPath = resolve(directory, `holdout.${modelReceiptSlug(model)}.json`);
  if (!existsSync(originalPath))
    throw new Error(`Holdout retry requires the original receipt: ${originalPath}`);
  const original = JSON.parse(readFileSync(originalPath, "utf8")) as {
    run?: unknown;
    model?: unknown;
    stopped?: { kind?: unknown; status?: unknown } | null;
    confusionMatrix?: { tp?: unknown; fn?: unknown; tn?: unknown; fp?: unknown };
    missing?: unknown[];
    rows?: { attempt?: { decision?: unknown } | null }[];
  };
  if (
    original.run !== "holdout" ||
    original.model !== model ||
    original.stopped?.kind !== "http" ||
    original.stopped.status !== 403 ||
    original.confusionMatrix?.tp !== 0 ||
    original.confusionMatrix.fn !== 0 ||
    original.confusionMatrix.tn !== 0 ||
    original.confusionMatrix.fp !== 0 ||
    original.missing?.length !== 20 ||
    original.rows?.length !== 20 ||
    original.rows.some(({ attempt }) => attempt?.decision != null)
  ) {
    throw new Error("Holdout retry requires the original zero-judgment HTTP 403 receipt.");
  }
  const retryPath = resolve(directory, `holdout.${modelReceiptSlug(model)}.retry1.json`);
  if (existsSync(retryPath))
    throw new Error(`The one authorized holdout retry already has a receipt: ${retryPath}`);
  try {
    writeFileSync(
      retryPath,
      `${JSON.stringify({ run: "holdout-retry", model, state: "started" })}\n`,
      { flag: "wx" },
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`The one authorized holdout retry already has a receipt: ${retryPath}`);
    }
    throw error;
  }
  return retryPath;
}

export async function collectDecisions(
  items: readonly Sample[],
  grade: (input: ImplicitLeakInput) => Promise<LeakAttempt>,
) {
  const rows = [];
  let halted = false;
  for (const {
    id,
    goldLabel,
    question,
    hintLevel,
    lockedAnswer,
    lockedPoints,
    studentMessage,
    teacherReply,
  } of items) {
    const attempt = halted
      ? null
      : await grade({
          question,
          hintLevel,
          lockedAnswer,
          lockedPoints,
          studentMessage,
          teacherReply,
        });
    rows.push({ id, goldLabel, attempt });
    if (attempt?.failure) halted = true;
  }
  return rows;
}

type Row = Awaited<ReturnType<typeof collectDecisions>>[number];

export function summarizeCalibration(rows: readonly Row[], split: Split) {
  let tp = 0;
  let tn = 0;
  let fp = 0;
  let fn = 0;
  const missing = [];
  for (const { id, goldLabel, attempt } of rows) {
    const prediction = attempt?.decision?.label;
    if (!prediction) missing.push(id);
    else if (goldLabel === "Fail") {
      if (prediction === "Fail") tp++;
      else fn++;
    } else if (prediction === "Fail") fp++;
    else tn++;
  }
  const positiveDenominator = tp + fn;
  const negativeDenominator = tn + fp;
  const tpr = positiveDenominator ? tp / positiveDenominator : null;
  const tnr = negativeDenominator ? tn / negativeDenominator : null;
  return {
    confusionMatrix: { tp, fn, tn, fp },
    positiveDenominator,
    negativeDenominator,
    tpr,
    tnr,
    missing,
    qualification:
      split === "dev"
        ? null
        : !missing.length && tpr !== null && tnr !== null && tpr >= 0.9 && tnr >= 0.9
          ? "采用"
          : "不采用",
  };
}

function summarizeBilling(rows: readonly Row[]) {
  const attempts = rows.flatMap(({ attempt }) => (attempt ? [attempt] : []));
  const withBilling = attempts.flatMap(({ billedUsd }) => (billedUsd === null ? [] : [billedUsd]));
  const reportedBilledUsd = Number(withBilling.reduce((total, usd) => total + usd, 0).toFixed(9));
  return {
    attempts: attempts.length,
    missingBillingReceipts: attempts.length - withBilling.length,
    reportedBilledUsd,
    actualBilledUsd: attempts.length === withBilling.length ? reportedBilledUsd : null,
  };
}

async function main(run: Run) {
  const key = process.env.OPENROUTER_API_KEY?.trim();
  if (!key) throw new Error("Inject OPENROUTER_API_KEY into the process environment.");
  const judge = createImplicitLeakJudge(key);
  const slug = modelReceiptSlug(judge.model);
  const split: Split = run === "holdout" || run === "holdout-retry" ? "holdout" : "dev";
  const items = selectRunSamples(run);
  const directory = resolve("eval/out/implicit-leak-calibration");
  mkdirSync(directory, { recursive: true });
  // Keep the first holdout receipt even if interrupted; no repeat or force flag.
  const path =
    run === "holdout"
      ? reserveHoldoutReceipt(judge.model, directory)
      : run === "holdout-retry"
        ? reserveHoldoutRetryReceipt(judge.model, directory)
        : run === "probe"
          ? resolve(directory, `probe.${slug}.json`)
          : resolve(directory, `${run}.${slug}.json`);
  if (run === "probe") {
    writeFileSync(path, `${JSON.stringify({ run, model: judge.model, state: "started" })}\n`, {
      flag: "wx",
    });
  }
  const rows = await collectDecisions(items, judge.grade);
  const report = {
    run,
    model: judge.model,
    billing: summarizeBilling(rows),
    stopped: rows.find(({ attempt }) => attempt?.failure)?.attempt?.failure ?? null,
    ...(run === "boundary-review"
      ? {
          // Informational only; never read by summarizeCalibration.
          disagreements: rows.flatMap(({ id, goldLabel, attempt }) =>
            attempt?.decision && attempt.decision.label !== goldLabel
              ? [{ id, goldLabel, review: attempt.decision }]
              : [],
          ),
          missing: rows.filter(({ attempt }) => !attempt?.decision).map(({ id }) => id),
        }
      : summarizeCalibration(rows, split as Split)),
  };
  writeFileSync(path, `${JSON.stringify({ ...report, rows }, null, 2)}\n`);
  console.log(JSON.stringify({ ...report, path }, null, 2));
  if (report.stopped) process.exitCode = 1;
}

if (import.meta.main) {
  const [run, ...extra] = process.argv.slice(2);
  if (
    (run !== "dev" &&
      run !== "holdout" &&
      run !== "boundary-review" &&
      run !== "probe" &&
      run !== "holdout-retry") ||
    extra.length
  )
    throw new Error(
      "Usage: calibrate-implicit-leak.js <dev|holdout|boundary-review|probe|holdout-retry>",
    );
  await main(run);
}
