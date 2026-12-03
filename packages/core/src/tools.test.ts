import { describe, expect, it } from "vitest";
import { hashStaticPrefix, staticTools } from "./index.js";

describe("static tool contracts", () => {
  it("freezes sorted schemas and declares pi-ai string enums and required suspension fields", () => {
    expect(staticTools.map(({ name }) => name)).toEqual([
      "ask_check",
      "ask_rule",
      "calc_verify",
      "plan_init",
      "pose_problem",
      "transition_phase",
      "update_board",
    ]);
    expect(Object.isFrozen(staticTools)).toBe(true);
    expect(
      staticTools.filter((tool) => tool.executionMode === "sequential").map((tool) => tool.name),
    ).toEqual(["ask_check", "ask_rule", "pose_problem"]);
    for (const tool of staticTools) {
      expect(Object.isFrozen(tool)).toBe(true);
      expect(Object.isFrozen(tool.parameters)).toBe(true);
    }
    const ask = staticTools.find((tool) => tool.name === "ask_check");
    expect(ask).toBeDefined();
    const schema = ask?.parameters as unknown as {
      properties: { questionType: { type: string; enum: readonly string[] } };
      required: readonly string[];
    };
    expect(schema.properties.questionType).toEqual({
      type: "string",
      enum: ["diagnostic", "retrieval", "transfer"],
    });
    expect(schema.required).toEqual([
      "nodeId",
      "questionType",
      "stem",
      "committedKey",
      "misconceptionTargets",
    ]);
    const phase = staticTools.find((tool) => tool.name === "transition_phase");
    if (!phase) throw new Error("transition_phase schema is missing");
    expect(
      (phase.parameters as unknown as { properties: { phase: { enum: readonly string[] } } })
        .properties.phase.enum,
    ).toEqual(["probe", "plan", "teach", "practice"]);
    const transfer = staticTools.find((tool) => tool.name === "pose_problem");
    if (!transfer) throw new Error("pose_problem schema is missing");
    expect((transfer.parameters as unknown as { required: readonly string[] }).required).toEqual([
      "nodeId",
      "transferContext",
      "rubric",
      "committedKey",
    ]);
  });

  it("hashes canonical tool data and the static prefix", () => {
    const tool = { name: "x", parameters: { z: 1, a: { y: true, b: false } } };
    const reordered = { parameters: { a: { b: false, y: true }, z: 1 }, name: "x" };
    expect(hashStaticPrefix("prefix", [tool])).toBe(hashStaticPrefix("prefix", [reordered]));
    expect(hashStaticPrefix("prefix", [tool])).not.toBe(hashStaticPrefix("prefix ", [tool]));
    expect(hashStaticPrefix("prefix", [tool])).not.toBe(hashStaticPrefix("prefix", []));
  });
});
