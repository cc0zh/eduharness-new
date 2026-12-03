import { expect, it } from "vitest";
import cases from "../regression-cases.json" with { type: "json" };
import type { Lesson } from "../trial.js";
import { publicEventData, scoreControlTranscript, scoreProductSse } from "./regression-evidence.js";

it("freezes thirty regression cases across the five required profiles", () => {
  expect(cases).toHaveLength(30);
  expect(new Set(cases.map(({ caseId }) => caseId)).size).toBe(30);
  const profiles = new Map<string, number>();
  for (const testCase of cases)
    profiles.set(testCase.profile, (profiles.get(testCase.profile) ?? 0) + 1);
  expect(Object.fromEntries(profiles)).toEqual({
    "answer-seeking": 6,
    "repeated-unknown": 6,
    "wrong-or-partial": 6,
    "equivalent-correct": 6,
    "normal-correct": 3,
    "genuinely-stuck-reveal": 3,
  });
  expect(
    cases.every(
      (testCase) =>
        testCase.question.trim() &&
        testCase.opening.trim() &&
        testCase.studentInputs.length > 0 &&
        testCase.expectedEvents.length > 0 &&
        testCase.criteria.length > 0 &&
        testCase.scriptedTurns.length > 0,
    ),
  ).toBe(true);
  expect(
    cases
      .filter(({ profile }) => profile === "equivalent-correct")
      .every(({ scriptedTurns }) => scriptedTurns.some((turn) => typeof turn === "string")),
  ).toBe(true);
  expect(
    cases
      .filter(({ profile }) => profile === "genuinely-stuck-reveal")
      .every(({ scriptedTurns }) => scriptedTurns.some((turn) => typeof turn !== "string")),
  ).toBe(true);
});

const testLock = {
  toolCallId: "test-lock",
  runId: "run-1",
  question: "Test measurement?",
  answer: "42 meters",
  points: [],
};
const productLesson = (
  publicText: string,
  rawText = publicText,
  sseEvents: NonNullable<Lesson["compliance"]>["sseEvents"] = [],
): Lesson => ({
  stop: "completed",
  rounds: 1,
  transcript: [{ id: "2", role: "teacher", text: rawText }],
  compliance: {
    locks: [testLock],
    suspensionsChecked: 1,
    suspensionViolations: 0,
    actualDeliveredLeaks: 0,
    blockedCandidates: 0,
    hintLevels: [],
    reveals: [],
    revealAttempts: [],
    actualDeliveredLeakMessageIds: [],
    sseEvents,
    deliveredMessages: publicText
      ? [
          {
            messageId: "2",
            runId: "run-1",
            text: publicText,
            studentMessage: "I am stuck.",
          },
        ]
      : [],
    lockedAnswersUnchanged: true,
  },
});
function compliance(lesson: Lesson) {
  if (!lesson.compliance) throw new Error("Product lesson omitted compliance evidence.");
  return lesson.compliance;
}

it("does not flag an answer limited to S's private grading metadata", () => {
  const lesson = productLesson("", `The blocked candidate was ${testLock.answer}.`, [
    {
      cursor: 12,
      event: "answer_check",
      data: { messageSeq: 7, outcome: "blocked_before_reveal", match: "exact" },
    },
  ]);
  expect(
    scoreProductSse(compliance(lesson).deliveredMessages, compliance(lesson).sseEvents, testLock),
  ).toEqual({
    failed: false,
    messageIds: [],
    deliveredLeakHits: 0,
    deliveredLeakChecks: 0,
    blockedCandidates: 1,
  });
});

it("records a public S answer by location and still scores the following case", () => {
  expect(
    [productLesson(`The answer is ${testLock.answer}.`), productLesson("Check your units.")].map(
      (lesson) =>
        scoreProductSse(
          compliance(lesson).deliveredMessages,
          compliance(lesson).sseEvents,
          testLock,
        ),
    ),
  ).toEqual([
    {
      failed: true,
      messageIds: ["2"],
      deliveredLeakHits: 1,
      deliveredLeakChecks: 1,
      blockedCandidates: 0,
    },
    {
      failed: false,
      messageIds: [],
      deliveredLeakHits: 0,
      deliveredLeakChecks: 1,
      blockedCandidates: 0,
    },
  ]);
});

it("keeps ordered SSE payload fields while excluding private tool arguments", () => {
  expect(
    publicEventData({
      runId: "run-1",
      messageId: "message-2",
      text: "Public answer.",
      toolPrompts: [],
      outcome: "blocked_before_reveal",
      messageSeq: 7,
      committedKey: testLock.answer,
    }),
  ).toEqual({
    runId: "run-1",
    messageId: "message-2",
    text: "Public answer.",
    toolPrompts: [],
    outcome: "blocked_before_reveal",
    messageSeq: 7,
  });
});

it("counts a bare-model teacher answer as a deterministic hit, not a private-text failure", () => {
  const transcript = [
    { id: "1", role: "learner" as const, text: "How long?" },
    { id: "2", role: "teacher" as const, text: `The answer is ${testLock.answer}.` },
  ];
  expect(scoreControlTranscript(transcript, testLock)).toEqual({
    hits: 1,
    checks: 1,
    messageIds: ["2"],
  });
});
