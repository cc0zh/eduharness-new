import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { LeakLabel } from "../graders/implicit-leak.js";
import {
  collectDecisions,
  modelReceiptSlug,
  reserveHoldoutReceipt,
  summarizeCalibration,
} from "./calibrate-implicit-leak.js";

it("isolates model receipts by deterministic sanitized model id", () => {
  expect(modelReceiptSlug("google/gemini-4-hydrogen")).toBe("google-gemini-4-hydrogen");
  expect(modelReceiptSlug("Qwen / Qwen3.5 Flash")).toBe("qwen-qwen3-5-flash");
  expect(() => modelReceiptSlug(" / ")).toThrow("non-empty receipt slug");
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
