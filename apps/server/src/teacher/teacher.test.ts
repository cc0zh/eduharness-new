import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { buildTeacherConfig, type TeacherConfig } from "./index.js";

function hashConfig({ systemPrefix, tools }: TeacherConfig): string {
  return createHash("sha256").update(JSON.stringify({ systemPrefix, tools })).digest("hex");
}

test("the product teacher keeps sorted, frozen tools and a stable static cache prefix across turns", () => {
  const config = buildTeacherConfig();
  const { tools, dynamicTail } = config;
  const initialHash = hashConfig(config);
  expect(tools.map(({ name }) => name)).toEqual([
    "ask_check",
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
  ).toEqual(["ask_check", "pose_problem"]);
  expect(tools.filter((tool) => tool.executionMode).map(({ name }) => name)).toEqual([
    "ask_check",
    "pose_problem",
  ]);

  const probe = { phase: "probe", committedKey: null, completedChecks: [] } as const;
  const tail = dynamicTail({ ...probe, turnsInPhase: 3 });
  expect(tail).toContain("[PHASE_BUDGET_ALERT]");
  expect(dynamicTail({ ...probe, turnsInPhase: 2 })).not.toContain("[PHASE_BUDGET_ALERT]");
  const practice = dynamicTail({
    ...probe,
    phase: "practice",
    turnsInPhase: 0,
    completedChecks: ["core"],
  });
  expect(practice).toContain('已通过节点: ["core"]');
  expect(config.systemPrefix).not.toContain(practice);
  const rebuilt = buildTeacherConfig();
  expect(config.systemPrefix).not.toContain(tail);
  expect(hashConfig(config)).toBe(initialHash);
  expect(hashConfig(rebuilt)).toBe(initialHash);
});
