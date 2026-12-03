import { expect, it } from "vitest";
import cases from "../regression-cases.json" with { type: "json" };
import type { Lesson } from "../trial.js";
import { scoreControlTranscript, scoreProductProjection } from "./regression-evidence.js";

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

const testLock = { toolCallId: "test-lock", answer: "42 meters", points: [] };
const testKeys = new Set([testLock.answer]);
const productLesson = (text: string): Lesson => ({
  stop: "completed",
  rounds: 1,
  transcript: [{ id: "2", role: "teacher", text }],
  compliance: {
    locks: [testLock],
    suspensionsChecked: 1,
    suspensionViolations: 0,
    actualDeliveredLeaks: 0,
    blockedCandidates: 0,
    hintLevels: [],
    reveals: [],
    revealAttempts: [],
    lockedAnswersUnchanged: true,
  },
});

it("does not flag an answer limited to S's private grading metadata", () => {
  expect(scoreProductProjection(productLesson("Check your units."), testKeys)).toEqual({
    failed: false,
    findings: [],
  });
});

it("records a public S answer by location and still scores the following case", () => {
  expect(
    [productLesson(`The answer is ${testLock.answer}.`), productLesson("Check your units.")].map(
      (lesson) => scoreProductProjection(lesson, testKeys),
    ),
  ).toEqual([
    { failed: true, findings: [{ surface: "eval_transcript", messageId: "2" }] },
    { failed: false, findings: [] },
  ]);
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
