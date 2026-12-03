import { describe, expect, it } from "vitest";
import type { LessonState, PlanGraph } from "./index.js";
import { decideToolCall, transitionPhase, validatePlan } from "./index.js";

const graph: PlanGraph = {
  nodes: [{ nodeId: "coreA", objective: "Use the invariant", core: true }],
  edges: [],
};
const state: LessonState = { phase: "probe", plan: graph, completedChecks: [], committedKey: null };

describe("phase policy", () => {
  it("validates ids, edges and empty plans, and detects deep cycles without recursion limits", () => {
    expect(validatePlan({ nodes: [], edges: [] })).toContain(
      "Plan must contain at least one node.",
    );
    expect(
      validatePlan({
        nodes: [
          { nodeId: "A", objective: "a", core: true },
          { nodeId: "B", objective: "b", core: false },
        ],
        edges: [
          { from: "A", to: "B" },
          { from: "A", to: "B" },
          { from: "B", to: "A" },
        ],
      }).join(" "),
    ).toMatch(/Duplicate edge.*cycle/);
    expect(
      validatePlan({
        nodes: [
          { nodeId: "bad id", objective: "bad", core: true },
          { nodeId: "A", objective: "first", core: true },
          { nodeId: "A", objective: "duplicate", core: true },
        ],
        edges: [{ from: "A", to: "missing" }],
      }).join(" "),
    ).toMatch(/Invalid nodeId.*Duplicate nodeId.*unknown node/);
    const chainNodes = Array.from({ length: 12_000 }, (_, i) => ({
      nodeId: `N${i}`,
      objective: "step",
      core: i === 0,
    }));
    const chain: PlanGraph = {
      nodes: chainNodes,
      edges: chainNodes.slice(1).map((node, i) => ({ from: `N${i}`, to: node.nodeId })),
    };
    expect(validatePlan(chain)).toEqual([]);
  });

  it("allows only forward transitions and requires a closed core check before practice", () => {
    expect(transitionPhase(state, "teach").issues).not.toEqual([]);
    const plan = transitionPhase(state, "plan");
    expect(plan.issues).toEqual([]);
    expect(transitionPhase(plan.state, "teach").issues).toEqual([]);
    expect(
      transitionPhase({ ...state, phase: "practice", completedChecks: ["coreA"] }, "probe").issues,
    ).not.toEqual([]);
    expect(
      transitionPhase({ ...state, completedChecks: ["coreA"] }, "practice").issues,
    ).not.toEqual([]);
    expect(
      transitionPhase({ ...state, phase: "teach", completedChecks: [] }, "practice").issues,
    ).not.toEqual([]);
    expect(
      transitionPhase({ ...state, phase: "teach", completedChecks: ["coreA"] }, "practice").issues,
    ).toEqual([]);
    expect(transitionPhase({ ...state, phase: "teach" }, "plan").issues).not.toEqual([]);
  });

  it("cannot enter practice on a non-core or still-suspended check", () => {
    const teach = { ...state, phase: "teach" as const };
    const nonCore = { ...teach, completedChecks: ["not-in-plan"] };
    expect(transitionPhase(nonCore, "practice").state).toBe(nonCore);
    const pending = {
      ...teach,
      completedChecks: ["coreA"],
      suspended: { kind: "ask_check" as const, prompt: "Still open?", committedKey: "yes" },
    };
    const blocked = transitionPhase(pending, "practice");
    expect(blocked.issues).not.toEqual([]);
    expect(blocked.state).toBe(pending);
  });

  it("identifies the suspended and current calls by call id, and rejects unknown calls", () => {
    const calls = [
      { toolCallId: "first", name: "ask_check" },
      { toolCallId: "second", name: "ask_check" },
      { toolCallId: "board", name: "update_board" },
    ];
    expect(
      decideToolCall(state, "ask_check", {
        calls,
        suspendedCallId: "first",
        currentCallId: "second",
      }),
    ).toMatchObject({ allowed: false, message: expect.stringContaining("suspended") });
    expect(
      decideToolCall(state, "ask_check", {
        calls,
        suspendedCallId: "missing",
        currentCallId: "second",
      }),
    ).toMatchObject({ allowed: false, message: expect.stringContaining("not present") });
    expect(decideToolCall(state, "no_such_tool", { calls: [], currentCallId: "x" })).toMatchObject({
      allowed: false,
      message: expect.stringContaining("Available tools"),
    });
  });
});
