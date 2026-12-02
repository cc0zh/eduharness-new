import { describe, expect, it } from "vitest";
import type { CheckEvent, LessonState } from "./index.js";
import { applyCheckTransition, describeCheckTransition } from "./index.js";

const plan = {
  nodes: [
    { nodeId: "optional", objective: "Explore an example", core: false },
    { nodeId: "core", objective: "Explain the invariant", core: true },
  ],
  edges: [],
} as const;

describe("suspended check state", () => {
  it("suspends, records answers and judgments, and closes only correct core checks", () => {
    const exactKey = '{ "answer": "2:3", "spacing": "preserved" }';
    const initial: LessonState = {
      phase: "teach",
      plan,
      completedChecks: [],
      committedKey: exactKey,
    };
    let state = applyCheckTransition(initial, {
      type: "ask_check",
      nodeId: "optional",
      questionType: "retrieval",
      stem: "Recall the relation.",
      committedKey: "new key must not replace it",
      misconceptionTargets: ["reverse the ratio"],
    });
    expect(state.suspended).toMatchObject({
      kind: "ask_check",
      nodeId: "optional",
      questionType: "retrieval",
    });
    state = applyCheckTransition(state, { type: "answer", answer: "attempt" });
    state = applyCheckTransition(state, { type: "judge", correct: true });
    expect(state.completedChecks).toEqual([]);
    state = applyCheckTransition(state, {
      type: "ask_check",
      nodeId: "core",
      questionType: "transfer",
      stem: "Explain why the ratio stays fixed.",
      committedKey: "replacement",
      misconceptionTargets: [],
    });
    state = applyCheckTransition(state, { type: "answer", answer: "Both terms scale equally." });
    state = applyCheckTransition(state, { type: "judge", correct: true });
    expect(state.completedChecks).toEqual(["core"]);
    expect(JSON.stringify(state.committedKey)).toBe(JSON.stringify(exactKey));
  });

  it("supports transfer-problem suspension and preserves the first committed key byte-for-byte", () => {
    const key = '{\n  "result": 12, "unit": "cm"\n}';
    let state: LessonState = {
      phase: "practice",
      plan,
      completedChecks: ["core"],
      committedKey: null,
    };
    state = applyCheckTransition(state, {
      type: "pose_problem",
      nodeId: "core",
      transferContext: "A similar shape has twice the scale factor.",
      rubric: "Explain the changed area ratio.",
      committedKey: key,
    });
    const serialized = JSON.stringify(state.committedKey);
    expect(state.suspended).toMatchObject({
      kind: "pose_problem",
      prompt: "A similar shape has twice the scale factor.",
    });
    state = applyCheckTransition(state, { type: "answer", answer: "The area ratio is four." });
    state = applyCheckTransition(state, { type: "judge", correct: true });
    expect(JSON.stringify(state.committedKey)).toBe(serialized);
    expect(describeCheckTransition(state, { type: "judge", correct: false })).toBe(
      "reject: no suspended task",
    );
  });

  it("rejects invalid event shapes and does not mutate the prior state", () => {
    const state: LessonState = {
      phase: "teach",
      plan,
      completedChecks: [],
      committedKey: "frozen",
    };
    const invalid = {
      type: "ask_check",
      nodeId: "core",
      questionType: "invalid",
      stem: "Why?",
      committedKey: "replacement",
      misconceptionTargets: [],
    } as unknown as CheckEvent;
    expect(applyCheckTransition(state, invalid)).toEqual(state);
    expect(state.committedKey).toBe("frozen");
    expect(describeCheckTransition(state, { type: "answer", answer: "x" })).toBe(
      "reject: no suspended task",
    );
  });
});
