import { expect, it } from "vitest";
import cases from "../regression-cases.json" with { type: "json" };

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
