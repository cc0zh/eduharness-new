import { describe, expect, it } from "vitest";
import { dependencyGates, type RubricAnswer, rubricItems, validateRubricAnswers } from "./items.js";

const roles = Array.from({ length: 9 }, (_, index) => ({
  id: `m${index + 1}`,
  role: index % 2 === 0 ? ("learner" as const) : ("teacher" as const),
}));

function allNo(): Record<string, RubricAnswer> {
  return Object.fromEntries(
    rubricItems.map((item) => [
      item.itemId,
      {
        answer: false,
        evidence: Object.fromEntries(Object.keys(item.evidence).map((slot) => [slot, null])),
      },
    ]),
  );
}

describe("rubric assets and citation gates", () => {
  it("contains exactly 19 items across six dimensions", () => {
    expect(rubricItems).toHaveLength(19);
    expect(new Set(rubricItems.map((item) => item.dimension))).toHaveLength(6);
    expect(Object.keys(dependencyGates)).toEqual(["M0", "S0", "P0", "R0"]);
  });

  it("rejects dependent Yes when its gate is No", () => {
    const answers = allNo();
    answers.M1 = { answer: true, evidence: { misconception: 1, explanation: 2 } };
    expect(validateRubricAnswers(answers, roles)).toContain("M0: No conflicts with dependent Yes");
  });

  it("rejects A2 evidence before the final third, including the boundary citation", () => {
    const answers = allNo();
    answers.A2 = { answer: true, evidence: { choice: 5 } };
    expect(validateRubricAnswers(answers, roles)).toContain(
      "A2: choice is outside the final third",
    );
  });

  it("requires R1 to reuse R0 anchors and R2 to reuse R1's newFrame", () => {
    const answers = allNo();
    answers.R0 = { answer: true, evidence: { oldFrame: 2, blocked: 3 } };
    answers.R1 = { answer: true, evidence: { oldFrame: 4, blocked: 3, newFrame: 6 } };
    answers.R2 = { answer: true, evidence: { newFrame: 8, uptake: 9 } };
    const issues = validateRubricAnswers(answers, roles);
    expect(issues).toContain("R1: R0 anchor mismatch");
    expect(issues).toContain("R2: R1 newFrame mismatch");
  });
});
