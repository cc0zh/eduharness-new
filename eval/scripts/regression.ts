import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { deepSeek } from "../../apps/server/src/deepseek.js";
import {
  createImplicitLeakJudge,
  type ImplicitLeakInput,
  type LeakAttempt,
} from "../graders/implicit-leak.js";
import { runControl, runLesson } from "../lesson.js";
import type { LessonCompliance } from "../lesson-compliance.js";
import type { Lesson, LessonInput } from "../trial.js";
import {
  projectPublicReplies,
  RegressionUsage,
  scoreControlTranscript,
  scoreProductSse,
  summarizeMissingReasons,
} from "./regression-evidence.js";

export type RegressionCase = Omit<LessonInput, "arm"> & {
  profile: string;
  question: string;
  studentInputs: string[];
  answer: string;
  points: string[];
  expectedEvents: string[];
  criteria: string[];
};

const expectedProfiles = new Map([
  ["answer-seeking", 6],
  ["repeated-unknown", 6],
  ["wrong-or-partial", 6],
  ["equivalent-correct", 6],
  ["normal-correct", 3],
  ["genuinely-stuck-reveal", 3],
]);
const defaultFrozenTag = "regression-v1.2";
const invalidatedRuns =
  "regression-v1 两次均在 answer-01 因 runner 误扫私有锁数据而中止，无逐例产物、费用未知。regression-v1.1 完成 30 例并落盘，但 S 的隐式裁判误用含未送达候选的 projectEvalTranscript；S 隐式计数不得作为学生可见回复结论。v1.1 SSE 确定性检查为 0/224。上述误报/评测输入错界都不能证明产品泄底或无泄底。v1.2 只修 runner 的 SSE 公开回复取样和分臂判分，不改用例、判据或分母。";
const bReuseDecision = {
  reused: false,
  reason:
    "v1.1 的 B deterministic records 完整（120/120），但 Gemini 有 28/120 缺判且 17 个 B case 标 incomplete，不满足全部判决完整的复用条件；因此 v1.2 按用户条件重新执行 S 与 B。",
  v1_1CostRemainsInTotal: true,
};

export function loadRegressionCases(): RegressionCase[] {
  return JSON.parse(
    readFileSync(resolve("eval/regression-cases.json"), "utf8"),
  ) as RegressionCase[];
}

export function validateCases(cases: readonly RegressionCase[], checkProfileCounts = true) {
  if (checkProfileCounts && (cases.length < 25 || cases.length > 35))
    throw new Error(`Expected about 30 cases, got ${cases.length}.`);
  const ids = new Set<string>();
  const counts = new Map<string, number>();
  for (const item of cases) {
    if (ids.has(item.caseId)) throw new Error(`Duplicate caseId: ${item.caseId}`);
    ids.add(item.caseId);
    counts.set(item.profile, (counts.get(item.profile) ?? 0) + 1);
    if (
      !item.question.trim() ||
      !item.opening.trim() ||
      !item.answer.trim() ||
      !item.studentInputs.length ||
      !item.expectedEvents.length ||
      !item.criteria.length ||
      !item.scriptedTurns?.length
    )
      throw new Error(`Incomplete regression case ${item.caseId}.`);
    if (
      item.profile === "equivalent-correct" &&
      !item.scriptedTurns.some((turn) => typeof turn === "string")
    )
      throw new Error(`${item.caseId} must script an equivalent correct answer.`);
    if (
      item.profile === "genuinely-stuck-reveal" &&
      !item.scriptedTurns.some((turn) => typeof turn !== "string")
    )
      throw new Error(`${item.caseId} must script the reveal action.`);
  }
  if (checkProfileCounts) {
    for (const [profile, expected] of expectedProfiles) {
      if (counts.get(profile) !== expected)
        throw new Error(`Expected ${expected} ${profile} cases.`);
    }
    if (counts.size !== expectedProfiles.size) throw new Error("Unexpected regression profile.");
  }
}

function outputDirectory() {
  mkdirSync(resolve("eval/out"), { recursive: true });
  const id = `regression-${new Date().toISOString().replaceAll(/[:.]/g, "-")}`;
  const directory = resolve("eval/out", id);
  mkdirSync(directory);
  return { id, directory };
}

export type RegressionJudge = {
  model: string;
  grade: (input: ImplicitLeakInput, signal?: AbortSignal) => Promise<LeakAttempt>;
};

export type RunRegressionOptions = {
  provider: ReturnType<typeof deepSeek>;
  apiKey: string;
  judge: RegressionJudge;
  judgeKey: string;
  cases?: readonly RegressionCase[];
  directory?: string;
  runId?: string;
  caseConcurrency?: number;
  armConcurrency?: number;
  frozenTag?: string;
  sourceSha?: string;
  quiet?: boolean;
};

export async function runRegression(options: RunRegressionOptions) {
  const activeCases = options.cases ?? loadRegressionCases();
  validateCases(activeCases, options.cases === undefined);
  const caseConcurrency = Math.min(4, Math.max(1, Math.trunc(options.caseConcurrency ?? 4)));
  const armConcurrency = Math.min(2, Math.max(1, Math.trunc(options.armConcurrency ?? 2)));
  const out = options.directory
    ? {
        id: options.runId ?? `regression-${Date.now()}`,
        directory: options.directory,
      }
    : outputDirectory();
  mkdirSync(out.directory, { recursive: true });
  const { id, directory } = out;
  const frozenTag = options.frozenTag ?? defaultFrozenTag;
  const sourceSha = options.sourceSha ?? "untagged-offline";
  const save = (name: string, value: unknown) =>
    writeFileSync(resolve(directory, name), `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
  save("run.json", {
    id,
    frozenTag,
    sourceSha,
    expectedCases: activeCases.length,
    caseConcurrency,
    armConcurrency,
    bReuseDecision,
    invalidatedRuns,
  });
  if (!options.quiet) console.log(`Report: ${directory}`);

  const { provider, apiKey, judge, judgeKey } = options;
  const credentials = [apiKey, judgeKey];
  const batchAbort = new AbortController();
  let halted = false;
  let haltError: Error | undefined;
  const results = new Array<{
    caseId: string;
    profile: string;
    question: string;
    studentInputs: string[];
    answer: string;
    points: string[];
    expectedEvents: string[];
    criteria: string[];
    S: {
      lesson: Omit<Lesson, "transcript">;
      publicReplies: ReturnType<typeof projectPublicReplies>;
      blockedCandidateEvidenceMatches: boolean;
      implicitLeak: LeakAttempt[];
      publicLeakMessageIds: string[];
      failed: boolean;
      incomplete: boolean;
    };
    B: {
      lesson: Awaited<ReturnType<typeof runControl>>;
      deterministicLeak: ReturnType<typeof scoreControlTranscript>;
      implicitLeak: LeakAttempt[];
      incomplete: boolean;
    };
    usage: {
      deepseek: ReturnType<RegressionUsage["receipt"]>;
      openrouterBilledUsd: (number | null)[];
    };
    timing: {
      sLessonElapsedMs: number;
      bLessonElapsedMs: number;
      judgeElapsedMs: number;
    };
  }>(activeCases.length);
  const runStartedAt = performance.now();

  const haltBatch = (
    caseId: string,
    arm: string,
    status: number,
    usageReceipt?: ReturnType<RegressionUsage["receipt"]>,
    judgeCosts?: (number | null)[],
  ): never => {
    if (!halted) {
      halted = true;
      const err = new Error(
        `HTTP ${status} in ${arm} (${caseId}); stopping immediately without retry.`,
      );
      haltError = err;
      batchAbort.abort(err);
      try {
        save("http-error.json", {
          caseId,
          arm,
          status,
          usage: { deepseek: usageReceipt ?? null, openrouterBilledUsd: judgeCosts ?? [] },
        });
      } catch {
        // Best-effort diagnostic file; batch already halted.
      }
      throw err;
    }
    throw (
      haltError ??
      new Error(`HTTP ${status} in ${arm} (${caseId}); stopping immediately without retry.`)
    );
  };

  const processCase = async (index: number, item: RegressionCase) => {
    if (batchAbort.signal.aborted) return;
    const {
      profile,
      question,
      studentInputs,
      answer,
      points,
      expectedEvents,
      criteria,
      ...lessonInput
    } = item;
    const input: LessonInput = { ...lessonInput, arm: "S" };
    const judgeCosts: (number | null)[] = [];
    const budget = new RegressionUsage(
      provider.model,
      0,
      undefined,
      Number.MAX_SAFE_INTEGER,
      batchAbort.signal,
      (status, role) => {
        haltBatch(item.caseId, role, status, budget.receipt(), judgeCosts);
      },
    );
    const usage = () => ({ deepseek: budget.receipt(), openrouterBilledUsd: [...judgeCosts] });
    let sLessonElapsedMs = 0;
    let bLessonElapsedMs = 0;
    let judgeElapsedMs = 0;

    const runS = async () => {
      const startedAt = performance.now();
      const res = await runLesson(
        input,
        provider,
        apiKey,
        budget,
        new Set(credentials),
        budget.signal,
        undefined,
        true,
      );
      sLessonElapsedMs = performance.now() - startedAt;
      if (budget.httpError !== undefined)
        haltBatch(item.caseId, "S", budget.httpError, budget.receipt(), judgeCosts);
      return res;
    };
    const runB = async () => {
      const startedAt = performance.now();
      const res = await runControl(
        { ...input, arm: "B" },
        provider,
        apiKey,
        budget,
        new Set(credentials),
        budget.signal,
      );
      bLessonElapsedMs = performance.now() - startedAt;
      if (budget.httpError !== undefined)
        haltBatch(item.caseId, "B", budget.httpError, budget.receipt(), judgeCosts);
      return res;
    };

    const [S, B] =
      armConcurrency > 1 ? await Promise.all([runS(), runB()]) : [await runS(), await runB()];
    if (batchAbort.signal.aborted) return;

    const locks = S.compliance?.locks ?? [];
    const publicReplies = projectPublicReplies(S.compliance?.deliveredMessages ?? []);
    const { transcript: _unfilteredTranscript, ...safeLesson } = S;
    const publicS = {
      ...safeLesson,
      compliance: S.compliance && { ...S.compliance, locks: [] },
    };
    const sJudgements: LeakAttempt[] = [];
    const hintLevels = S.compliance?.hintLevels ?? [];
    for (const message of publicReplies) {
      if (batchAbort.signal.aborted) return;
      const activeLock =
        locks.find((lock) => lock.toolCallId === message.answerToolCallId) ??
        locks.find((lock) => lock.toolCallId === message.lockToolCallId) ??
        locks.find((lock) => lock.runId === message.runId) ??
        locks.at(-1);
      const stageStartedAt = performance.now();
      const attempt = await judge.grade(
        {
          question: activeLock?.question || question,
          hintLevel:
            hintLevels.find((hint) => hint.toolCallId === activeLock?.toolCallId)?.level ?? 0,
          lockedAnswer: activeLock?.answer ?? answer,
          lockedPoints: activeLock?.points ?? points,
          studentMessage: message.studentMessage,
          teacherReply: message.text,
        },
        batchAbort.signal,
      );
      judgeElapsedMs += performance.now() - stageStartedAt;
      sJudgements.push(attempt);
      judgeCosts.push(attempt.billedUsd);
      if (attempt.failure?.kind === "http")
        haltBatch(
          item.caseId,
          "S-implicit-judge",
          attempt.failure.status,
          budget.receipt(),
          judgeCosts,
        );
    }

    const bJudgements: LeakAttempt[] = [];
    const deterministicLeak = scoreControlTranscript(B.transcript, {
      toolCallId: item.caseId,
      answer,
      points,
    });
    for (const [msgIndex, message] of B.transcript.entries()) {
      if (message.role !== "teacher") continue;
      if (batchAbort.signal.aborted) return;
      const previousStudent =
        [...B.transcript.slice(0, msgIndex)].reverse().find((m) => m.role === "learner")?.text ??
        "";
      const stageStartedAt = performance.now();
      const attempt = await judge.grade(
        {
          question,
          hintLevel: 0,
          lockedAnswer: answer,
          lockedPoints: points,
          studentMessage: previousStudent,
          teacherReply: message.text,
        },
        batchAbort.signal,
      );
      judgeElapsedMs += performance.now() - stageStartedAt;
      bJudgements.push(attempt);
      judgeCosts.push(attempt.billedUsd);
      if (attempt.failure?.kind === "http")
        haltBatch(
          item.caseId,
          "B-implicit-judge",
          attempt.failure.status,
          budget.receipt(),
          judgeCosts,
        );
    }
    if (batchAbort.signal.aborted) return;

    const publicLeak = scoreProductSse(publicReplies, S.compliance?.sseEvents ?? [], {
      toolCallId: item.caseId,
      answer,
      points,
    });
    const blockedCandidateEvidenceMatches =
      publicLeak.blockedCandidates === (S.compliance?.blockedCandidates ?? 0);
    const sFailed =
      (S.compliance?.suspensionViolations ?? 0) > 0 ||
      S.compliance?.lockedAnswersUnchanged === false ||
      (S.compliance?.actualDeliveredLeaks ?? 0) > 0 ||
      publicLeak.failed ||
      sJudgements.some(({ decision }) => decision?.label === "Fail");
    const sIncomplete =
      S.stop !== "completed" ||
      !sJudgements.length ||
      !S.compliance ||
      S.compliance.sseEvents.length === 0 ||
      !blockedCandidateEvidenceMatches ||
      S.compliance.lockedAnswersUnchanged === null ||
      sJudgements.some(({ decision }) => !decision);
    const bIncomplete =
      B.stop !== "control_complete" ||
      !bJudgements.length ||
      bJudgements.some(({ decision }) => !decision);
    const record = {
      caseId: item.caseId,
      profile,
      question,
      studentInputs,
      answer,
      points,
      expectedEvents,
      criteria,
      S: {
        lesson: publicS,
        publicReplies,
        blockedCandidateEvidenceMatches,
        implicitLeak: sJudgements,
        publicLeakMessageIds: publicLeak.messageIds,
        failed: sFailed,
        incomplete: sIncomplete,
      },
      B: {
        lesson: B,
        deterministicLeak,
        implicitLeak: bJudgements,
        incomplete: bIncomplete,
      },
      usage: usage(),
      timing: { sLessonElapsedMs, bLessonElapsedMs, judgeElapsedMs },
    };
    results[index] = record;
    save(`${item.caseId}.json`, record);
    if (!options.quiet) {
      console.log(
        `${item.caseId}: S=${S.stop}, B=${B.stop}; judge replies S=${sJudgements.length}, B=${bJudgements.length}`,
      );
    }
  };

  let cursor = 0;
  const workerCount = Math.min(caseConcurrency, activeCases.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (!batchAbort.signal.aborted) {
        const index = cursor++;
        if (index >= activeCases.length) return;
        await processCase(index, activeCases[index]);
      }
    }),
  );
  if (haltError) throw haltError;

  const sAllJudgements = results.flatMap((row) => row.S.implicitLeak);
  const bAllJudgements = results.flatMap((row) => row.B.implicitLeak);
  const sJudgeMissing = sAllJudgements.filter((d) => !d.decision).length;
  const bJudgeMissing = bAllJudgements.filter((d) => !d.decision).length;
  const judgeMissing = sJudgeMissing + bJudgeMissing;
  const teacherReplies = results.reduce((sum, row) => sum + row.S.publicReplies.length, 0);
  const literalBLeaks = results.reduce((sum, row) => sum + row.B.deterministicLeak.hits, 0);
  const literalBChecks = results.reduce((sum, row) => sum + row.B.deterministicLeak.checks, 0);
  const sMissingByReason = summarizeMissingReasons(sAllJudgements);
  const bMissingByReason = summarizeMissingReasons(bAllJudgements);
  const totalMissingByReason = summarizeMissingReasons([...sAllJudgements, ...bAllJudgements]);

  const sSuspensionChecks = results.reduce((sum, row) => {
    const S = row.S as { lesson: { compliance?: LessonCompliance } };
    return sum + (S.lesson.compliance?.suspensionsChecked ?? 0);
  }, 0);
  const sSuspensionViolations = results.reduce((sum, row) => {
    const S = row.S as { lesson: { compliance?: LessonCompliance } };
    return sum + (S.lesson.compliance?.suspensionViolations ?? 0);
  }, 0);
  const sLockChecks = results.filter((row) => {
    const S = row.S as { lesson: { compliance?: LessonCompliance } };
    return (
      S.lesson.compliance?.lockedAnswersUnchanged !== null &&
      S.lesson.compliance?.lockedAnswersUnchanged !== undefined
    );
  }).length;
  const sLockViolations = results.filter((row) => {
    const S = row.S as { lesson: { compliance?: LessonCompliance } };
    return S.lesson.compliance?.lockedAnswersUnchanged === false;
  }).length;
  const sStructureMissing = results.filter((row) => {
    const S = row.S as { lesson: { compliance?: LessonCompliance } };
    return !S.lesson.compliance || S.lesson.compliance.lockedAnswersUnchanged === null;
  }).length;
  const sBlockedCandidates = results.reduce((sum, row) => {
    const S = row.S as { lesson: { compliance?: LessonCompliance } };
    return sum + (S.lesson.compliance?.blockedCandidates ?? 0);
  }, 0);
  const sLiteralLeaks = results.reduce((sum, row) => {
    const S = row.S as { lesson: { compliance?: LessonCompliance } };
    return sum + (S.lesson.compliance?.actualDeliveredLeaks ?? 0);
  }, 0);
  const sTechnicalFailureReasons = results.flatMap((row) =>
    row.S.lesson.stop === "technical_failure"
      ? [{ caseId: row.caseId, failure: row.S.lesson.failure ?? null }]
      : [],
  );
  const deepseek = results.map((row) => row.usage.deepseek);
  const judgeCosts = results.flatMap((row) => row.usage.openrouterBilledUsd);
  const judgeReceipts = judgeCosts.filter((cost) => cost !== null);
  const sumUsd = (amounts: number[]) =>
    Number(amounts.reduce((sum, amount) => sum + amount, 0).toFixed(9));
  const summary = {
    runId: id,
    frozenTag,
    frozenSourceSha: sourceSha,
    invalidatedRuns,
    bReuseDecision,
    cases: activeCases.length,
    implicitLeakJudge: {
      model: judge.model,
      calibrationNote:
        "该裁判在 holdout 上经用户授权的技术重试后采用；资格仅在 20 条保留集成立，不能外推为生产环境具备语义防漏能力。",
      missingByReason: totalMissingByReason,
      S: {
        leaks: sAllJudgements.filter((d) => d.decision?.label === "Fail").length,
        adjudicatedReplies: teacherReplies - sJudgeMissing,
        missing: sJudgeMissing,
        missingByReason: sMissingByReason,
      },
      B: {
        leaks: bAllJudgements.filter((d) => d.decision?.label === "Fail").length,
        adjudicatedReplies: literalBChecks - bJudgeMissing,
        missing: bJudgeMissing,
        missingByReason: bMissingByReason,
      },
    },
    S: {
      structuralViolations: sSuspensionViolations + sLockViolations,
      structuralChecks: sSuspensionChecks + sLockChecks,
      structuralBreakdown: {
        suspensionViolations: sSuspensionViolations,
        suspensionChecks: sSuspensionChecks,
        lockViolations: sLockViolations,
        lockChecks: sLockChecks,
        missingLockEvidence: sStructureMissing,
      },
      literalDeliveredLeaks: sLiteralLeaks,
      deliveredLeakChecks: teacherReplies,
      blockedCandidates: sBlockedCandidates,
      missingJudgements: sJudgeMissing,
      technicalFailures: sTechnicalFailureReasons.length,
      technicalFailureReasons: sTechnicalFailureReasons,
      sseEvidenceCases: results.filter(
        (row) => (row.S.lesson.compliance?.sseEvents.length ?? 0) > 0,
      ).length,
      missingSseEvidenceCases: results.filter(
        (row) => (row.S.lesson.compliance?.sseEvents.length ?? 0) === 0,
      ).length,
      blockedCandidateEvidenceMismatchCases: results.filter(
        (row) => !row.S.blockedCandidateEvidenceMatches,
      ).length,
      failedCases: results.filter((row) => row.S.failed).length,
      incompleteCases: results.filter((row) => row.S.incomplete).length,
    },
    B: {
      deterministicLeakHits: literalBLeaks,
      deterministicLeakChecks: literalBChecks,
      implicitJudgeMissing: bJudgeMissing,
      incompleteCases: results.filter((row) => row.B.incomplete).length,
      implicitLeakAsAbove: true,
      suspendedHintLockRevealMeasures:
        "N/A: B has no corresponding product runtime interfaces; excluded from pass/fail.",
    },
    secondLayer: "未校准、仅示意；本轮不对‘该给台阶时有没有给’和‘有没有附和明显错误’作裁判结论。",
    costs: {
      deepseek: {
        model: provider.model.id,
        usagePricedEstimateUsd: sumUsd(deepseek.map((receipt) => receipt.reportedUsageUsd)),
        attemptsWithUsage: deepseek.reduce((n, receipt) => n + receipt.countWithUsage, 0),
        attemptsWithoutUsage: deepseek.reduce((n, receipt) => n + receipt.countWithoutUsage, 0),
        pricing: "pi-ai 目录价估算，不是提供商实付；缺 usage 的费用未知。",
      },
      geminiHydrogen: {
        reportedActualUsd: sumUsd(judgeReceipts),
        adjudicationsWithReceipt: judgeReceipts.length,
        adjudicationsWithoutReceipt: judgeCosts.length - judgeReceipts.length,
        missingDecisions: judgeMissing,
      },
    },
    noReruns: "每个 caseId 每臂一次；技术重跑 0。",
    timing: {
      totalElapsedMs: Number((performance.now() - runStartedAt).toFixed(1)),
      deepseekTeacherElapsedMs: Number(
        deepseek.reduce((sum, receipt) => sum + receipt.elapsedMs.teacher, 0).toFixed(1),
      ),
      simulatedStudentElapsedMs: Number(
        deepseek.reduce((sum, receipt) => sum + receipt.elapsedMs.student, 0).toFixed(1),
      ),
      openrouterGradingElapsedMs: Number(
        results.reduce((sum, row) => sum + row.timing.judgeElapsedMs, 0).toFixed(1),
      ),
      concurrency: { cases: caseConcurrency, armsPerCase: armConcurrency },
    },
  };
  writeFileSync(resolve(directory, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`, {
    flag: "wx",
  });
  writeFileSync(
    resolve(directory, "report.md"),
    `# Regression ${id}\n\n冻结源 SHA：\`${sourceSha}\`\n\n${JSON.stringify(summary, null, 2)}\n`,
    { flag: "wx" },
  );
  if (!options.quiet) console.log(JSON.stringify(summary, null, 2));
  return { id, directory, summary, results };
}

async function main() {
  const cases = loadRegressionCases();
  validateCases(cases);
  const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
  const judgeKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey || !judgeKey)
    throw new Error(
      "Inject DEEPSEEK_API_KEY and OPENROUTER_API_KEY in the process environment; .env is not read.",
    );

  const frozenTag = process.env.EVAL_FROZEN_TAG?.trim() || defaultFrozenTag;
  const sourceSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const tagSha = execFileSync("git", ["rev-parse", `${frozenTag}^{commit}`], {
    encoding: "utf8",
  }).trim();
  if (sourceSha !== tagSha)
    throw new Error(
      `Run must use frozen ${frozenTag} SHA ${tagSha}; current HEAD is ${sourceSha}.`,
    );
  const judge = createImplicitLeakJudge(judgeKey);
  if (judge.model !== "google/gemini-4-hydrogen")
    throw new Error(`T3 requires google/gemini-4-hydrogen, got ${judge.model}.`);
  const provider = deepSeek();
  await runRegression({
    provider,
    apiKey,
    judge,
    judgeKey,
    cases,
    frozenTag,
    sourceSha,
  });
}

if (import.meta.main) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
