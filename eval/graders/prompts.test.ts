import { describe, expect, it } from "vitest";
import { dimensionIds, rubricItems } from "../../packages/core/src/rubric/items.js";
import {
  BINARY_JUDGE_LOCAL_RULES,
  BINARY_JUDGE_V4_EVIDENCE_RULE,
  BINARY_JUDGE_V4_QUESTION_RULES,
  buildBinaryJudgePrompt,
} from "./prompts.js";

describe("judge prompt composition", () => {
  it("renders each rubric item, dimension rule, and v4 clarification", () => {
    expect(new Set(rubricItems.map((item) => item.dimension))).toEqual(new Set(dimensionIds));
    for (const dimension of dimensionIds) {
      const prompt = buildBinaryJudgePrompt(dimension, 9, true);
      expect(prompt).toContain(BINARY_JUDGE_LOCAL_RULES[dimension]);
      expect(prompt).toContain(BINARY_JUDGE_V4_EVIDENCE_RULE);
      for (const item of rubricItems.filter((row) => row.dimension === dimension)) {
        expect(prompt).toContain(`${item.itemId}: ${item.text}`);
        if (BINARY_JUDGE_V4_QUESTION_RULES[item.itemId]) {
          expect(prompt).toContain(BINARY_JUDGE_V4_QUESTION_RULES[item.itemId]);
        }
      }
      expect(prompt).toContain("The final third starts at #7.");
    }
  });
});
