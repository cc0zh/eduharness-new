import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RULE_OVERLAP_THRESHOLD, ruleOverlap } from "../../packages/core/src/rule-evidence.ts";

const [oldDir, newDir, annotationsPath] = process.argv.slice(2);
if (!oldDir || !newDir || !annotationsPath) {
  throw new Error(
    "Usage: node eval/scripts/compare-rule-readings.mjs <v1-dir> <new-dir> <annotations.json>",
  );
}
const annotations = JSON.parse(readFileSync(annotationsPath, "utf8"));
const ids = [
  "successive-percentages",
  "heat-and-temperature",
  "convex-lens-image",
  "decimal-multiplication",
];
const stages = ["probe", "plan", "teach", "practice"];
const json = (directory, filename) => JSON.parse(readFileSync(join(directory, filename), "utf8"));
const round = (n, places = 4) => Number(n.toFixed(places));
const replyText = (text) => text.replace(/^\[作答\]\s*/, "").split(/\n\[(?:思路|置信度)\]/, 1)[0];

function speech(teachers) {
  const size = teachers.map(({ text }) => [...text].length);
  const questions = teachers.map(({ text }) => (text.match(/[？?]/g) ?? []).length);
  const mean = (items) =>
    items.length ? round(items.reduce((a, b) => a + b, 0) / items.length, 2) : null;
  return {
    teacherMessages: teachers.length,
    averageChars: mean(size),
    longestChars: size.length ? Math.max(...size) : null,
    averageQuestionMarks: mean(questions),
    atMostOneQuestionShare: questions.length
      ? round(questions.filter((n) => n <= 1).length / questions.length)
      : null,
  };
}

function boundaryChains(turns, notes, questionId) {
  const tags = new Map();
  for (const { id, chain, condition, excerpt } of notes) {
    const i = turns.findIndex((message) => message.id === String(id));
    if (
      i < 0 ||
      turns[i].role !== "teacher" ||
      Number(id) >= questionId ||
      turns[i + 1]?.role !== "learner" ||
      !chain?.trim() ||
      !condition?.trim() ||
      !excerpt?.trim() ||
      !turns[i].text.includes(excerpt) ||
      tags.has(String(id))
    ) {
      throw new Error(`Invalid boundary annotation #${id}.`);
    }
    tags.set(String(id), { chain, condition });
  }
  const chains = [];
  let previous;
  for (const message of turns.filter(({ role }) => role === "teacher")) {
    const tag = tags.get(message.id);
    if (tag && tag.chain === previous?.chain && tag.condition !== previous.condition) {
      chains.at(-1).ids.push(message.id);
    } else if (tag) {
      chains.push({ chain: tag.chain, ids: [message.id] });
    }
    previous = tag;
  }
  return { longest: Math.max(0, ...chains.map(({ ids }) => ids.length)), chains };
}

function transferCoverage(answer, parts) {
  if (!answer) {
    if (parts.length) throw new Error("Coverage annotations without a transfer reply.");
    return { status: "none", submittedParts: 0, requiredParts: 0 };
  }
  if (
    !parts.length ||
    parts.some(({ task }) => !task?.trim()) ||
    new Set(parts.map(({ task }) => task)).size !== parts.length
  ) {
    throw new Error(`Missing or duplicate task annotation for transfer answer #${answer.id}.`);
  }
  const submittedParts = parts.filter(({ excerpt }) => {
    if (excerpt === null) return false;
    if (!excerpt?.trim() || !replyText(answer.text).includes(excerpt))
      throw new Error(`Coverage excerpt not found in #${answer.id}.`);
    return true;
  }).length;
  return {
    status:
      submittedParts === parts.length ? "complete" : submittedParts ? "partial" : "no_attempt",
    submittedParts,
    requiredParts: parts.length,
  };
}

function rules(turns, attempts, legacyId, questionId) {
  return (attempts ?? (legacyId ? [{ answerId: String(legacyId), status: null }] : [])).map(
    (attempt) => {
      const index = turns.findIndex(({ id }) => id === attempt.answerId);
      const answer = turns[index];
      const teacher = turns[index - 1];
      if (
        answer?.role !== "learner" ||
        teacher?.role !== "teacher" ||
        Number(answer.id) >= questionId
      )
        throw new Error(`Invalid pre-transfer self-statement #${attempt.answerId}.`);
      const overlap = ruleOverlap(replyText(answer.text), teacher.text);
      if (
        attempt.previousOverlap !== undefined &&
        (attempt.previousOverlap !== overlap || attempt.teacherId !== teacher.id)
      )
        throw new Error(`Runtime/recomputed self-statement evidence mismatch #${answer.id}.`);
      return {
        ...attempt,
        teacherId: teacher.id,
        previousOverlap: round(overlap),
        previousVerdict: overlap >= RULE_OVERLAP_THRESHOLD ? "parrot" : "non_parrot",
        ...(attempt.maxPriorOverlap === undefined
          ? {}
          : { maxPriorOverlap: round(attempt.maxPriorOverlap) }),
      };
    },
  );
}

function cohort(directory, notes, legacy) {
  const receipt = json(directory, "run-receipt.json");
  const records = ids.slice(0, receipt.attemptedCases).map((caseId) => {
    const { lesson, cost } = json(directory, `${caseId}.json`);
    const turns = lesson.transcript;
    const note = notes[caseId];
    const answerId =
      lesson.transferAnswerId ??
      (legacy && lesson.stop === "transfer_answered"
        ? turns.findLast(({ role }) => role === "learner")?.id
        : undefined);
    const answer = turns.find(({ id, role }) => id === answerId && role === "learner");
    const questionId =
      lesson.transferQuestionId ?? (legacy && answer ? String(Number(answer.id) - 1) : null);
    const cutoff = questionId === null ? Infinity : Number(questionId);
    const attempts = rules(turns, lesson.ruleAttempts, note.ruleAnswerId, cutoff);
    const adopted = legacy ? attempts.at(-1) : attempts.find(({ status }) => status === "accepted");
    const parrots = attempts.filter(({ status }) => status === "parrot");
    return {
      teachers: turns.filter(({ role }) => role === "teacher"),
      row: {
        caseId,
        rounds: lesson.rounds,
        stages: lesson.stages,
        allFourStages: stages.every((stage) => lesson.stages.includes(stage)),
        stop: lesson.stop,
        lastMessageId: turns.at(-1)?.id ?? null,
        transferQuestionId: questionId,
        transferAnswerId: answer?.id ?? null,
        transferSubmitted: lesson.stop === "transfer_answered" && !!answer,
        transferCoverage: transferCoverage(answer, note.parts),
        hasStatementBeforeTransfer: !!adopted && questionId !== null,
        ruleAttempts: attempts,
        adoptedRule: adopted ?? null,
        runtimeParrotRejections: legacy ? null : parrots.length,
        reaskedAfterParrot: legacy
          ? null
          : parrots.some(({ answerId }) =>
              attempts.some((a) => Number(a.answerId) > Number(answerId)),
            ),
        boundary: boundaryChains(turns, note.boundary, cutoff),
        rejectedTools: { ask_rule: null, ...lesson.rejectedTools },
        ruleGateDenials: lesson.ruleGateDenials ?? null,
        costUsd: cost.reportedUsd,
      },
    };
  });
  const lessons = records.map(({ row, teachers }) => ({ ...row, ...speech(teachers) }));
  return {
    aggregate: {
      ...speech(records.flatMap(({ teachers }) => teachers)),
      preTransferNonParrotLessons: lessons.filter(
        (r) => r.hasStatementBeforeTransfer && r.adoptedRule?.previousVerdict === "non_parrot",
      ).length,
      boundaryAtLeastThreeLessons: lessons.filter((r) => r.boundary.longest >= 3).length,
      allFourStagesLessons: lessons.filter((r) => r.allFourStages).length,
      transferSubmittedLessons: lessons.filter((r) => r.transferSubmitted).length,
      costUsd: round(
        lessons.reduce((sum, r) => sum + r.costUsd, 0),
        9,
      ),
    },
    lessons,
  };
}

const old = cohort(oldDir, annotations.old, true);
const fresh = cohort(newDir, annotations.new, false);
const targets = {
  preTransferNonParrotLessons: fresh.aggregate.preTransferNonParrotLessons >= 3,
  boundaryAtLeastThreeLessons: fresh.aggregate.boundaryAtLeastThreeLessons >= 2,
  averageChars: fresh.aggregate.averageChars !== null && fresh.aggregate.averageChars <= 200,
  allFourStagesLessons: fresh.aggregate.allFourStagesLessons === 4,
};
console.log(
  JSON.stringify({ overlapThreshold: RULE_OVERLAP_THRESHOLD, old, new: fresh, targets }, null, 2),
);
