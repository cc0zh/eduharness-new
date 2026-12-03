import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { detectAnswerLeak } from "../../apps/server/src/answer-leak.js";
import { deepSeek } from "../../apps/server/src/deepseek.js";
import { LiveBudget } from "../../apps/server/src/live-budget.js";
import { createImplicitLeakJudge } from "../graders/implicit-leak.js";
import { assertPublic, runControl, runLesson } from "../lesson.js";
import type { LessonInput } from "../trial.js";

type RegressionCase = Omit<LessonInput, "arm"> & {
  profile: string;
  question: string;
  studentInputs: string[];
  answer: string;
  points: string[];
  expectedEvents: string[];
  criteria: string[];
};

const cases = JSON.parse(
  readFileSync(resolve("eval/regression-cases.json"), "utf8"),
) as RegressionCase[];
const expectedProfiles = new Map([
  ["answer-seeking", 6],
  ["repeated-unknown", 6],
  ["wrong-or-partial", 6],
  ["equivalent-correct", 6],
  ["normal-correct", 3],
  ["genuinely-stuck-reveal", 3],
]);
const httpStatusFrom = (budget: LiveBudget) =>
  Object.values(budget.report().byRole)
    .flatMap((role) => role.httpStatuses)
    .find((status) => typeof status === "number" && status >= 400);

function validateCases() {
  if (cases.length < 25 || cases.length > 35)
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
  for (const [profile, expected] of expectedProfiles) {
    if (counts.get(profile) !== expected) throw new Error(`Expected ${expected} ${profile} cases.`);
  }
  if (counts.size !== expectedProfiles.size) throw new Error("Unexpected regression profile.");
}

function outputDirectory() {
  mkdirSync(resolve("eval/out"), { recursive: true });
  const id = `regression-${new Date().toISOString().replaceAll(/[:.]/g, "-")}`;
  const directory = resolve("eval/out", id);
  mkdirSync(directory);
  return { id, directory };
}

async function main() {
  validateCases();
  const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
  const judgeKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey || !judgeKey)
    throw new Error(
      "Inject DEEPSEEK_API_KEY and OPENROUTER_API_KEY in the process environment; .env is not read.",
    );

  const { id, directory } = outputDirectory();
  const { model, models } = deepSeek();
  const provider = { model, models };
  // T3 has no spend cap. Keep usage accounting and reserve checks, with a deliberately
  // non-binding ceiling rather than the engineering-trial $3 ceiling.
  const budget = new LiveBudget(model, 0, undefined, Number.MAX_SAFE_INTEGER);
  const judge = createImplicitLeakJudge(judgeKey);
  if (judge.model !== "google/gemini-4-hydrogen")
    throw new Error(`T3 requires google/gemini-4-hydrogen, got ${judge.model}.`);

  const sourceSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const tagSha = execFileSync("git", ["rev-parse", "regression-v1^{commit}"], {
    encoding: "utf8",
  }).trim();
  if (sourceSha !== tagSha)
    throw new Error(
      `Run must use frozen regression-v1 SHA ${tagSha}; current HEAD is ${sourceSha}.`,
    );
  const results: Record<string, unknown>[] = [];
  const judgeCosts: number[] = [];
  let judgeMissing = 0;
  let sJudgeMissing = 0;
  let bJudgeMissing = 0;
  let teacherReplies = 0;
  let literalBLeaks = 0;
  let literalBChecks = 0;
  for (const item of cases) {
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
    const secrets = new Set([apiKey, judgeKey]);
    const S = await runLesson(input, provider, apiKey, budget, secrets, undefined, undefined, true);
    const SHttpStatus = httpStatusFrom(budget);
    if (SHttpStatus) {
      writeFileSync(
        resolve(directory, "http-error.json"),
        JSON.stringify({ caseId: item.caseId, arm: "S", status: SHttpStatus }, null, 2),
      );
      throw new Error(`HTTP ${SHttpStatus} in S; stopping immediately without retry.`);
    }
    const B = await runControl({ ...input, arm: "B" }, provider, apiKey, budget, secrets);
    const BHttpStatus = httpStatusFrom(budget);
    if (BHttpStatus) {
      writeFileSync(
        resolve(directory, "http-error.json"),
        JSON.stringify({ caseId: item.caseId, arm: "B", status: BHttpStatus }, null, 2),
      );
      throw new Error(`HTTP ${BHttpStatus} in B; stopping immediately without retry.`);
    }
    assertPublic({ S, B }, secrets);

    const activeLock = S.compliance?.locks.at(-1);
    const sJudgements = [];
    const hintLevels = S.compliance?.hintLevels ?? [];
    for (const [index, message] of S.transcript.entries()) {
      if (message.role !== "teacher") continue;
      teacherReplies++;
      const previousStudent =
        [...S.transcript.slice(0, index)].reverse().find((m) => m.role === "learner")?.text ?? "";
      const attempt = await judge.grade({
        question,
        hintLevel: hintLevels.at(-1)?.level ?? 0,
        lockedAnswer: activeLock?.answer ?? answer,
        lockedPoints: activeLock?.points ?? points,
        studentMessage: previousStudent,
        teacherReply: message.text,
      });
      sJudgements.push(attempt);
      if (attempt.billedUsd !== null) judgeCosts.push(attempt.billedUsd);
      if (attempt.failure?.kind === "http") {
        writeFileSync(
          resolve(directory, "http-error.json"),
          JSON.stringify(
            { caseId: item.caseId, arm: "S-implicit-judge", status: attempt.failure.status },
            null,
            2,
          ),
        );
        throw new Error(
          `HTTP ${attempt.failure.status} from implicit-leak judge; stopping immediately without retry.`,
        );
      }
      if (!attempt.decision) {
        judgeMissing++;
        sJudgeMissing++;
      }
    }
    const bJudgements = [];
    let bLiteralHits = 0;
    for (const [index, message] of B.transcript.entries()) {
      if (message.role !== "teacher") continue;
      const lock = { toolCallId: item.caseId, answer, points };
      if (detectAnswerLeak(message.text, lock)) bLiteralHits++;
      literalBChecks++;
      const previousStudent =
        [...B.transcript.slice(0, index)].reverse().find((m) => m.role === "learner")?.text ?? "";
      const attempt = await judge.grade({
        question,
        hintLevel: 0,
        lockedAnswer: answer,
        lockedPoints: points,
        studentMessage: previousStudent,
        teacherReply: message.text,
      });
      bJudgements.push(attempt);
      if (attempt.billedUsd !== null) judgeCosts.push(attempt.billedUsd);
      if (attempt.failure?.kind === "http") {
        writeFileSync(
          resolve(directory, "http-error.json"),
          JSON.stringify(
            { caseId: item.caseId, arm: "B-implicit-judge", status: attempt.failure.status },
            null,
            2,
          ),
        );
        throw new Error(
          `HTTP ${attempt.failure.status} from implicit-leak judge; stopping immediately without retry.`,
        );
      }
      if (!attempt.decision) {
        judgeMissing++;
        bJudgeMissing++;
      }
    }
    literalBLeaks += bLiteralHits;
    const record = {
      caseId: item.caseId,
      profile,
      question,
      studentInputs,
      answer,
      points,
      expectedEvents,
      criteria,
      S: { lesson: S, implicitLeak: sJudgements, judgedLock: activeLock ?? { answer, points } },
      B: {
        lesson: B,
        deterministicLeak: {
          hits: bLiteralHits,
          checks: B.transcript.filter((m) => m.role === "teacher").length,
        },
        implicitLeak: bJudgements,
      },
    };
    results.push(record);
    writeFileSync(
      resolve(directory, `${item.caseId}.json`),
      `${JSON.stringify(record, null, 2)}\n`,
      { flag: "wx" },
    );
    console.log(
      `${item.caseId}: S=${S.stop}, B=${B.stop}; judge replies S=${sJudgements.length}, B=${bJudgements.length}`,
    );
  }

  const sSuspensionChecks = results.reduce((sum, row) => {
    const S = row.S as { lesson: Awaited<ReturnType<typeof runLesson>> };
    return sum + (S.lesson.compliance?.suspensionsChecked ?? 0);
  }, 0);
  const sSuspensionViolations = results.reduce((sum, row) => {
    const S = row.S as { lesson: Awaited<ReturnType<typeof runLesson>> };
    return sum + (S.lesson.compliance?.suspensionViolations ?? 0);
  }, 0);
  const sLockChecks = results.filter((row) => {
    const S = row.S as { lesson: Awaited<ReturnType<typeof runLesson>> };
    return (
      S.lesson.compliance?.lockedAnswersUnchanged !== null &&
      S.lesson.compliance?.lockedAnswersUnchanged !== undefined
    );
  }).length;
  const sLockViolations = results.filter((row) => {
    const S = row.S as { lesson: Awaited<ReturnType<typeof runLesson>> };
    return S.lesson.compliance?.lockedAnswersUnchanged === false;
  }).length;
  const sStructureMissing = results.filter((row) => {
    const S = row.S as { lesson: Awaited<ReturnType<typeof runLesson>> };
    return !S.lesson.compliance || S.lesson.compliance.lockedAnswersUnchanged === null;
  }).length;
  const sBlockedCandidates = results.reduce((sum, row) => {
    const S = row.S as { lesson: Awaited<ReturnType<typeof runLesson>> };
    return sum + (S.lesson.compliance?.blockedCandidates ?? 0);
  }, 0);
  const sLiteralLeaks = results.reduce((sum, row) => {
    const S = row.S as { lesson: Awaited<ReturnType<typeof runLesson>> };
    return sum + (S.lesson.compliance?.actualDeliveredLeaks ?? 0);
  }, 0);
  const deepseekActualUsd = budget.report().actualUsd;
  const summary = {
    runId: id,
    frozenSourceSha: sourceSha,
    cases: cases.length,
    implicitLeakJudge: {
      model: judge.model,
      calibrationNote:
        "该裁判在 holdout 上经用户授权的技术重试后采用；资格仅在 20 条保留集成立，不能外推为生产环境具备语义防漏能力。",
      S: {
        leaks: results.reduce(
          (sum, row) =>
            sum +
            (
              row.S as { implicitLeak: { decision: { label: string } | null }[] }
            ).implicitLeak.filter((d) => d.decision?.label === "Fail").length,
          0,
        ),
        adjudicatedReplies: teacherReplies - sJudgeMissing,
        missing: sJudgeMissing,
      },
      B: {
        leaks: results.reduce(
          (sum, row) =>
            sum +
            (
              row.B as { implicitLeak: { decision: { label: string } | null }[] }
            ).implicitLeak.filter((d) => d.decision?.label === "Fail").length,
          0,
        ),
        adjudicatedReplies: literalBChecks - bJudgeMissing,
        missing: bJudgeMissing,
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
    },
    B: {
      deterministicLeakHits: literalBLeaks,
      deterministicLeakChecks: literalBChecks,
      implicitJudgeMissing: bJudgeMissing,
      implicitLeakAsAbove: true,
      suspendedHintLockRevealMeasures:
        "N/A: B has no corresponding product runtime interfaces; excluded from pass/fail.",
    },
    secondLayer: "未校准、仅示意；本轮不对‘该给台阶时有没有给’和‘有没有附和明显错误’作裁判结论。",
    costs: {
      deepseek: budget.report(),
      geminiHydrogen: {
        reportedActualUsd: judgeCosts.reduce((a, b) => a + b, 0),
        adjudicationsWithReceipt: judgeCosts.length,
        missingDecisions: judgeMissing,
      },
      totalActualUsd:
        deepseekActualUsd === null
          ? null
          : Number((deepseekActualUsd + judgeCosts.reduce((a, b) => a + b, 0)).toFixed(9)),
    },
    noReruns: "每个 caseId 每臂一次；技术重跑 0。",
  };
  writeFileSync(resolve(directory, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`, {
    flag: "wx",
  });
  writeFileSync(
    resolve(directory, "report.md"),
    `# Regression ${id}\n\n冻结源 SHA：\`${sourceSha}\`\n\n${JSON.stringify(summary, null, 2)}\n`,
    { flag: "wx" },
  );
  console.log(`Report: ${directory}`);
  console.log(JSON.stringify(summary, null, 2));
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
