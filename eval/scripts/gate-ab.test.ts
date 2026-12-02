import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { activeItemIds } from "../graders/active-rubric.js";
import type { Judgement, Judgements } from "../graders/anchors.js";
import { preregistration } from "../preregistration.js";
import type { TrialResult } from "../provider.js";
import { TRIAL } from "../trial.js";
import { pairing, renderGate } from "./gate-ab.js";
import { cleanTransferPass } from "./statistics.js";

const no = { status: "false", anchors: {} } as const;
const unknown = { status: "unjudgeable", reason: "missing_judgement" } as const;

function result(arm: "S" | "B", overrides: Partial<Judgements> = {}): TrialResult {
  const judgements = {
    ...(Object.fromEntries(activeItemIds.map((id) => [id, no])) as Judgements),
    ...overrides,
  };
  return {
    label: TRIAL,
    rubricVersion: preregistration.version,
    arm,
    caseId: "buoyancy",
    persona: "stubborn",
    lesson: { stop: "transfer_answered", rounds: 1, transcript: [] },
    judgeModel: "offline",
    judgements,
    transferV2: no,
    cleanTransferPass: cleanTransferPass(judgements, no),
  };
}

function pair(S?: TrialResult, B?: TrialResult) {
  return { S, B, C: undefined, caseId: "buoyancy", persona: "stubborn" };
}

it("separates paired N/A from missing verdicts and missing lessons", () => {
  const s = result("S", { R1: unknown });
  const b = result("B", { R1: unknown });
  expect(pairing([pair(s, b)], "S", ["R1"])).toMatchObject({ bothNA: 1, valid: 0, dropped: [] });
  expect(pairing([pair(s)], "S", ["R1"])).toMatchObject({
    bothNA: 0,
    dropped: ["buoyancy (S: N/A / B: missing_lesson)"],
  });
  expect(pairing([pair(s, result("B", { R0: unknown, R1: unknown }))], "S", ["R1"])).toMatchObject({
    bothNA: 0,
    valid: 0,
    dropped: [expect.stringContaining("B: dimension has no judgeable items")],
  });
});

it("uses applicable items for the inclusive 10% lesson limit and never treats the endpoint as N/A", () => {
  const yes: Judgement = { status: "true", anchors: {} };
  const s = result("S", { M0: yes, P0: yes, V1: unknown, R1: unknown, R2: unknown });
  const b = result("B", { M0: yes, P0: yes, V1: unknown });
  // Exactly one unknown among ten applicable core items passes; R is excluded.
  expect(pairing([pair(s, b)], "S").valid).toBe(1);
  // With fewer applicable items, the same single unknown exceeds the limit.
  expect(pairing([pair(result("S", { V1: unknown }), b)], "S")).toMatchObject({
    bothNA: 0,
    valid: 0,
    dropped: ["buoyancy (S: core lesson indeterminate fraction exceeds L0)"],
  });
  const gated = result("S", { M0: no, M1: unknown, M2: unknown, M3: unknown, P0: yes });
  expect(pairing([pair(gated, b)], "S").valid).toBe(1);
  const missingGate = result("S", { M0: unknown, M1: unknown, M2: unknown, M3: unknown, P0: yes });
  expect(pairing([pair(missingGate, b)], "S").valid).toBe(0);
});

it("replays old verdicts explicitly and keeps R failures visible without invalidating primary pairing or L0", ({
  onTestFinished,
}) => {
  const directory = mkdtempSync(join(tmpdir(), "eduharness-gate-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const invalid = { status: "unjudgeable", reason: "anchor_violation" } as const;
  const raws = [result("S", { R0: invalid, R1: invalid, R2: invalid }), result("B")].map(
    (fixture) => ({
      ...fixture,
      rubricVersion: "1.2",
      lesson: {
        ...fixture.lesson,
        transcript: [{ id: "1", role: "learner", text: "Public reply." }],
      },
    }),
  );
  const paths = raws.map(({ arm }) => join(directory, `stubborn--buoyancy--${arm}.json`));
  const contents = raws.map((raw) => JSON.stringify(raw));
  for (const [i, path] of paths.entries()) writeFileSync(path, contents[i]);

  expect(() => renderGate(directory)).toThrow("expected v1.3");
  const report = renderGate(directory, { offlineV12: true });
  expect(report).toContain("复用 v1.2 既有判分，非新跑批、无重判");
  expect(report).toContain("| S | 1/2 | 20.0% (1/5) | 0.0% (0/2) |");
  expect(report).toContain(
    "| buoyancy | S | M 1/1 / P 2/2 / V 2/2 / R 0/3 | 0 | 0.0% (0/5) | 达标 | 3/3 | 3 | false |",
  );
  expect(report).toContain("| cleanTransferPass S−B | 1/2 |");
  expect(paths.map((path) => readFileSync(path, "utf8"))).toEqual(contents);
});
