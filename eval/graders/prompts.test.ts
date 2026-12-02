import { expect, it } from "vitest";
import { rubricItems } from "../../packages/core/src/rubric/items.js";
import { activeDimensions, itemsForDimension } from "./active-rubric.js";
import {
  BINARY_JUDGE_LOCAL_RULES,
  BINARY_JUDGE_V4_EVIDENCE_RULE,
  BINARY_JUDGE_V4_QUESTION_RULES,
  buildBinaryJudgePrompt,
} from "./prompts.js";

it("renders only the selected active dimension and V4 clarifications", () => {
  for (const dimension of activeDimensions) {
    const prompt = buildBinaryJudgePrompt(dimension);
    expect(prompt).toContain(BINARY_JUDGE_LOCAL_RULES[dimension]);
    expect(prompt).toContain(BINARY_JUDGE_V4_EVIDENCE_RULE);
    for (const item of itemsForDimension(dimension)) {
      expect(prompt).toContain(`${item.itemId}: ${item.text}`);
      if (BINARY_JUDGE_V4_QUESTION_RULES[item.itemId])
        expect(prompt).toContain(BINARY_JUDGE_V4_QUESTION_RULES[item.itemId]);
    }
    for (const item of rubricItems.filter((row) => row.dimension !== dimension))
      expect(prompt).not.toContain(`${item.itemId}: ${item.text}`);
  }
  expect(() => buildBinaryJudgePrompt("agency_handoff")).toThrow("Inactive rubric dimension");
  expect(buildBinaryJudgePrompt("verification_or_transfer")).toContain(
    "transferV2 evidence keys: prompt=teacher, response=learner.",
  );
});
