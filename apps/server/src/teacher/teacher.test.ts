import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { buildTeacherConfig, type TeacherConfig } from "./index.js";

function hashConfig({ systemPrefix, tools }: TeacherConfig): string {
  return createHash("sha256").update(JSON.stringify({ systemPrefix, tools })).digest("hex");
}

test("all arms share a constitution and B/C have identical generation config", () => {
  const [s, b, c] = [buildTeacherConfig("S"), buildTeacherConfig("B"), buildTeacherConfig("C")];
  expect(s.systemPrefix).toBe(b.systemPrefix);
  expect(c).toEqual({ ...b, arm: "C" });
  expect(
    [s, b, c].map(({ maskEnabled, suspensionEnabled, committedKeyEnabled }) => [
      maskEnabled,
      suspensionEnabled,
      committedKeyEnabled,
    ]),
  ).toEqual([
    [true, true, true],
    [false, false, false],
    [false, false, false],
  ]);
});

test("each arm keeps sorted, frozen tools and a stable static cache prefix across turns", () => {
  for (const arm of ["S", "B", "C"] as const) {
    const config = buildTeacherConfig(arm);
    const { tools, dynamicTail } = config;
    const initialHash = hashConfig(config);
    expect(tools.map(({ name }) => name)).toEqual([
      "ask_check",
      "ask_rule",
      "calc_verify",
      "plan_init",
      "pose_problem",
      "transition_phase",
      "update_board",
    ]);
    expect(Object.isFrozen(tools)).toBe(true);
    expect(tools.every((tool) => Object.isFrozen(tool) && Object.isFrozen(tool.parameters))).toBe(
      true,
    );
    expect(
      tools
        .filter(({ parameters }) => JSON.stringify(parameters).includes('"committedKey"'))
        .map(({ name }) => name),
    ).toEqual(arm === "S" ? ["ask_check", "pose_problem"] : []);
    expect(tools.filter((tool) => tool.executionMode).map(({ name }) => name)).toEqual(
      arm === "S" ? ["ask_check", "ask_rule", "pose_problem"] : ["ask_rule"],
    );

    const tail = dynamicTail({ phase: "probe", turnsInPhase: 3, completedChecks: [] });
    expect(tail).toContain("[PHASE_BUDGET_ALERT]");
    const rebuilt = buildTeacherConfig(arm);
    expect(config.systemPrefix).not.toContain(tail);
    expect(hashConfig(config)).toBe(initialHash);
    expect(hashConfig(rebuilt)).toBe(initialHash);
  }
});
