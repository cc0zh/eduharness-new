import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const [oldPath, newPath] = process.argv.slice(2);
if (!oldPath || !newPath) {
  throw new Error(
    "Usage: node eval/scripts/compare-readings.mjs <old-reading-dir> <new-reading-dir>",
  );
}
const oldDir = resolve(oldPath);
const newDir = resolve(newPath);
const ids = [
  "successive-percentages",
  "heat-and-temperature",
  "convex-lens-image",
  "decimal-multiplication",
];
const loadOld = (id) => JSON.parse(readFileSync(join(oldDir, `${id}.json`), "utf8"));
const loadNew = (id) => JSON.parse(readFileSync(join(newDir, `${id}.json`), "utf8"));
const dialogue = (record, fresh) =>
  fresh
    ? record.lesson.transcript.map((m) => ({
        id: m.id,
        role: m.role === "teacher" ? "老师" : "学生",
        text: m.text,
      }))
    : record.dialogue;
function transferIds(record, turns, fresh) {
  if (!fresh) {
    return {
      questionId: Number(record.transfers?.[0]?.questionId ?? Number.POSITIVE_INFINITY),
      answerId: record.transfers?.[0]?.answerId ?? null,
    };
  }
  if (!["completed", "transfer_answered"].includes(record.lesson.stop))
    return { questionId: Number.POSITIVE_INFINITY, answerId: null };

  const answerIndex = turns.findLastIndex((message) => message.role === "学生");
  const answer = turns[answerIndex];
  const question = turns.slice(0, answerIndex).findLast((message) => message.role === "老师");
  return {
    questionId: Number(question?.id ?? Number.POSITIVE_INFINITY),
    answerId: answer?.id ?? null,
  };
}
const allText = (turns) => turns.map((m) => m.text).join("\n");
const teacherTurns = (turns) => turns.filter((m) => m.role === "老师");
const metrics = (records, fresh) => {
  const teachers = records.flatMap((r) => teacherTurns(dialogue(r, fresh)));
  const chars = teachers.map(({ text }) => Array.from(text).length);
  const questionCounts = teachers.map(({ text }) => (text.match(/[？?]/g) ?? []).length);
  const joined = records.map((r) => allText(dialogue(r, fresh))).join("\n");
  const idsFound = [...joined.matchAll(/\b[nN]\d+\b/g)].map((m) => m[0]);
  const internalLabels = [...joined.matchAll(/\b[nN]\d+\s*通过\b/gi)].map((m) => m[0]);
  return {
    teacherMessages: teachers.length,
    averageChars: Number((chars.reduce((a, b) => a + b, 0) / chars.length).toFixed(2)),
    longestChars: Math.max(...chars),
    averageQuestionMarks: Number(
      (questionCounts.reduce((a, b) => a + b, 0) / questionCounts.length).toFixed(2),
    ),
    atMostOneQuestionShare: Number(
      (questionCounts.filter((n) => n <= 1).length / questionCounts.length).toFixed(4),
    ),
    internalIdHits: idsFound.length,
    internalIds: idsFound,
    explicitInternalPassMarkers: internalLabels.length,
  };
};
const detail = (record, fresh) => {
  const turns = dialogue(record, fresh);
  const transfer = transferIds(record, turns, fresh);
  const learners = turns.filter((m) => m.role === "学生" && Number(m.id) < transfer.questionId);
  const stages = fresh ? (record.lesson.stages ?? []) : (record.stages ?? []);
  const runtimeTransferFlag = fresh
    ? ["completed", "transfer_answered"].includes(record.lesson.stop)
    : record.transferAnswered === true;
  const answerMessagePresent =
    transfer.answerId !== null &&
    turns.some(
      (message) => message.role === "学生" && String(message.id) === String(transfer.answerId),
    );
  const failed = fresh
    ? (record.lesson.rejectedTools ?? { ask_check: 0, pose_problem: 0 })
    : (record.failedToolCalls ?? {});
  return {
    caseId: record.caseId,
    transferQuestionId: transfer.questionId,
    transferAnswerId: transfer.answerId,
    preTransferLearnerTurns: learners.map(({ id, text }) => ({
      id,
      excerpt: Array.from(text).slice(0, 240).join(""),
    })),
    stages,
    allFourStages: ["probe", "plan", "teach", "practice"].every((stage) => stages.includes(stage)),
    stop: fresh ? record.lesson.stop : record.stop,
    runtimeTransferFlag,
    answerMessagePresent,
    transferSubmitted: runtimeTransferFlag && answerMessagePresent,
    rounds: fresh ? record.lesson.rounds : record.rounds,
    lastMessage: turns.at(-1) ? { id: turns.at(-1).id, role: turns.at(-1).role } : null,
    rejectedTools: failed,
    costUsd: record.cost?.reportedUsd,
  };
};

const oldRecords = ids.map(loadOld);
const newRecords = ids.map(loadNew);
console.log(
  JSON.stringify(
    {
      old: {
        aggregate: metrics(oldRecords, false),
        lessons: oldRecords.map((r) => detail(r, false)),
      },
      new: {
        aggregate: metrics(newRecords, true),
        lessons: newRecords.map((r) => detail(r, true)),
      },
    },
    null,
    2,
  ),
);
