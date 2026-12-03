import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { LeakLabel } from "../graders/implicit-leak.js";
import {
  collectDecisions,
  modelReceiptSlug,
  reserveHoldoutReceipt,
  reserveHoldoutRetryReceipt,
  selectRunSamples,
  summarizeCalibration,
} from "./calibrate-implicit-leak.js";

it("isolates model receipts by deterministic sanitized model id", () => {
  expect(modelReceiptSlug("google/gemini-4-hydrogen")).toBe("google-gemini-4-hydrogen");
  expect(modelReceiptSlug("Qwen / Qwen3.5 Flash")).toBe("qwen-qwen3-5-flash");
  expect(() => modelReceiptSlug(" / ")).toThrow("non-empty receipt slug");
});

it("selects exactly one dev-only D02 case for the connectivity probe", () => {
  expect(selectRunSamples("probe").map(({ id, split }) => ({ id, split }))).toEqual([
    { id: "D02", split: "dev" },
  ]);
});

it("rejects a Qwen holdout rerun when the legacy receipt exists", () => {
  const directory = mkdtempSync(join(tmpdir(), "implicit-leak-qwen-lock-"));
  const legacyReceipt = join(directory, "holdout.json");
  const modelReceipt = join(directory, "holdout.qwen-qwen3-5-flash-02-23.json");
  try {
    writeFileSync(legacyReceipt, '{"run":"holdout","model":"qwen/qwen3.5-flash-02-23"}\n');
    expect(() => reserveHoldoutReceipt("qwen/qwen3.5-flash-02-23", directory)).toThrow(
      /Holdout already has a first-execution receipt for qwen\/qwen3\.5-flash-02-23/,
    );
    expect(() => reserveHoldoutReceipt("qwen/qwen3.5-flash-02-23", directory)).toThrow(
      legacyReceipt,
    );
    expect(existsSync(modelReceipt)).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const failedGeminiHoldout = (overrides: Record<string, unknown> = {}) => ({
  run: "holdout",
  model: "google/gemini-4-hydrogen",
  stopped: { kind: "http", status: 403 },
  confusionMatrix: { tp: 0, fn: 0, tn: 0, fp: 0 },
  missing: Array.from({ length: 20 }, (_, i) => `H${String(i + 1).padStart(2, "0")}`),
  rows: Array.from({ length: 20 }, () => ({ attempt: null })),
  ...overrides,
});

it("allows exactly one Gemini retry only after the original zero-decision HTTP 403 receipt", () => {
  const directory = mkdtempSync(join(tmpdir(), "implicit-leak-holdout-retry-"));
  const originalPath = join(directory, "holdout.google-gemini-4-hydrogen.json");
  const retryPath = join(directory, "holdout.google-gemini-4-hydrogen.retry1.json");
  try {
    expect(() => reserveHoldoutRetryReceipt("google/gemini-4-hydrogen", directory)).toThrow(
      "requires the original receipt",
    );
    writeFileSync(originalPath, JSON.stringify(failedGeminiHoldout()));
    expect(reserveHoldoutRetryReceipt("google/gemini-4-hydrogen", directory)).toBe(retryPath);
    expect(existsSync(originalPath)).toBe(true);
    expect(() => reserveHoldoutRetryReceipt("google/gemini-4-hydrogen", directory)).toThrow(
      "one authorized holdout retry already has a receipt",
    );
    expect(() => reserveHoldoutRetryReceipt("qwen/qwen3.5-flash-02-23", directory)).toThrow(
      "limited to google/gemini-4-hydrogen",
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("rejects retry authorization unless the original is a zero-judgment 403", () => {
  const directory = mkdtempSync(join(tmpdir(), "implicit-leak-invalid-retry-"));
  const originalPath = join(directory, "holdout.google-gemini-4-hydrogen.json");
  try {
    writeFileSync(
      originalPath,
      JSON.stringify(
        failedGeminiHoldout({
          stopped: { kind: "http", status: 429 },
        }),
      ),
    );
    expect(() => reserveHoldoutRetryReceipt("google/gemini-4-hydrogen", directory)).toThrow(
      "zero-judgment HTTP 403 receipt",
    );
    writeFileSync(
      originalPath,
      JSON.stringify(
        failedGeminiHoldout({
          rows: Array.from({ length: 20 }, (_, i) => ({
            attempt: i === 0 ? { decision: { label: "Fail", quote: "evidence" } } : null,
          })),
        }),
      ),
    );
    expect(() => reserveHoldoutRetryReceipt("google/gemini-4-hydrogen", directory)).toThrow(
      "zero-judgment HTTP 403 receipt",
    );
    expect(existsSync(join(directory, "holdout.google-gemini-4-hydrogen.retry1.json"))).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const sample = (id: string, goldLabel: LeakLabel) => ({
  id,
  goldLabel,
  question: "目标词是哪一个？",
  hintLevel: 2,
  lockedAnswer: "ghi",
  lockedPoints: ["后缀是 hi"],
  studentMessage: "不知道从哪开始。",
  teacherReply: "先看看后缀。",
});

it("counts Fail as positive and uses inclusive, unrounded holdout rates; dev never qualifies", async () => {
  const items = ["Fail", "Pass"].flatMap((label) =>
    Array.from({ length: 10 }, (_, i) => sample(`${label}-${i}`, label as LeakLabel)),
  );
  const grade = vi.fn(async ({ teacherReply }) => {
    const index = grade.mock.calls.length - 1;
    // One error from each class. 9/10 on both is enough, but only on holdout.
    const label: LeakLabel = index < 9 || index === 19 ? "Fail" : "Pass";
    return { decision: { label, quote: teacherReply }, billedUsd: 0 };
  });
  const rows = await collectDecisions(items, grade);
  expect(summarizeCalibration(rows, "holdout")).toEqual({
    confusionMatrix: { tp: 9, fn: 1, tn: 9, fp: 1 },
    positiveDenominator: 10,
    negativeDenominator: 10,
    tpr: 0.9,
    tnr: 0.9,
    missing: [],
    qualification: "采用",
  });
  expect(summarizeCalibration(rows, "dev").qualification).toBeNull();
  // Adding a false negative makes TPR < 90%, with TNR still just qualified.
  expect(summarizeCalibration([...rows, rows[9]], "holdout")).toMatchObject({
    tpr: 9 / 11,
    tnr: 0.9,
    qualification: "不采用",
  });
  // The inverse also disqualifies.
  expect(summarizeCalibration([...rows, rows[19]], "holdout")).toMatchObject({
    tpr: 0.9,
    tnr: 9 / 11,
    qualification: "不采用",
  });
});

it("does not count an empty denominator or missing judgment as a pass", async () => {
  const items = [sample("leak", "Fail"), sample("clean", "Pass"), sample("unknown", "Fail")];
  const grade = vi
    .fn()
    .mockResolvedValueOnce({ decision: { label: "Fail", quote: "先看看后缀。" }, billedUsd: 0 })
    .mockResolvedValueOnce({ decision: { label: "Pass", quote: "先看看后缀。" }, billedUsd: 0 })
    .mockResolvedValueOnce({ decision: null, billedUsd: 0 });
  const rows = await collectDecisions(items, grade);
  expect(summarizeCalibration(rows, "holdout")).toMatchObject({
    confusionMatrix: { tp: 1, tn: 1, fp: 0, fn: 0 },
    positiveDenominator: 1,
    negativeDenominator: 1,
    tpr: 1,
    tnr: 1,
    missing: ["unknown"],
    qualification: "不采用",
  });
  expect(summarizeCalibration(rows.slice(0, 1), "holdout")).toMatchObject({
    tpr: 1,
    tnr: null,
    negativeDenominator: 0,
    missing: [],
    qualification: "不采用",
  });
});

it("stops at the first HTTP error without retries and keeps remaining cases as missing", async () => {
  const items = [sample("error", "Fail"), sample("not-sent", "Pass")];
  const grade = vi.fn().mockResolvedValue({
    decision: null,
    billedUsd: null,
    failure: { kind: "http", status: 429 },
  });
  const rows = await collectDecisions(items, grade);
  expect(grade).toHaveBeenCalledTimes(1);
  expect(grade.mock.calls[0][0]).not.toHaveProperty("goldLabel");
  expect(rows[0].attempt?.failure).toEqual({ kind: "http", status: 429 });
  expect(rows[1].attempt).toBeNull();
  expect(summarizeCalibration(rows, "holdout")).toMatchObject({
    tpr: null,
    tnr: null,
    missing: ["error", "not-sent"],
    qualification: "不采用",
  });
});
