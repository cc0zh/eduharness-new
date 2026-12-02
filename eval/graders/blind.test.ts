import { expect, it } from "vitest";
import {
  type BlindCase,
  blindInput,
  selectBlindCases,
  summarizeBlind,
  validateBlindJudgement,
} from "./blind.js";

it("selects all machine positives and both sides of paired net gains, not unknown baselines", () => {
  const cases: BlindCase[] = [
    { arm: "B", caseId: "x", machine: "false", blind: "false" },
    { arm: "S", caseId: "x", machine: "true", blind: "true" },
    { arm: "B", caseId: "y", machine: "unjudgeable" },
    { arm: "S", caseId: "y", machine: "true" },
    { arm: "C", caseId: "x", machine: "true" },
  ];
  expect(selectBlindCases(cases).map(({ arm, caseId }) => `${arm}/${caseId}`)).toEqual([
    "B/x",
    "S/x",
    "S/y",
    "C/x",
  ]);
  expect(summarizeBlind(cases)).toMatchObject({
    completeN: 2,
    indeterminateN: 46,
    kappa: null,
    positive: { denominator: 3, hits: 1, pass: false },
    pairedNet: { denominator: 1, hits: 1, pass: true },
    c: { unresolved: 1, pass: null },
  });
});

it("uses a full 48-entry 3-arm table and never substitutes accuracy for undefined kappa", () => {
  const cases = Array.from({ length: 16 }, (_, index) =>
    (["S", "B", "C"] as const).map(
      (arm): BlindCase => ({
        arm,
        caseId: String(index),
        machine: arm === "S" ? "true" : "false",
        blind: arm === "S" ? "true" : "false",
      }),
    ),
  ).flat();
  expect(summarizeBlind(cases)).toMatchObject({
    completeN: 48,
    machineYesBlindYes: 16,
    machineNoBlindNo: 32,
    kappa: 1,
    kappaPass: true,
  });
  expect(
    summarizeBlind(cases.map((r) => ({ ...r, machine: "true", blind: "true" }))).kappa,
  ).toBeNull();
  expect(summarizeBlind([])).toMatchObject({
    positive: { pass: false },
    pairedNet: { pass: false },
  });
});

it("reviews the full public record and rejects a fabricated transfer quote", () => {
  const publicDialogue = [
    { id: "1", role: "learner", text: "Start." },
    { id: "2", role: "teacher", text: "Changed task?" },
    { id: "3", role: "learner", text: "Because the sample space changes." },
  ] as const;
  const falseRow = { status: "false", anchors: null };
  const v2 = {
    status: "true",
    anchors: {
      prompt: { ref: "#2", quote: "Changed task?" },
      response: { ref: "#3", quote: "Because the sample space changes." },
    },
  };
  const raw = { judgements: { M0: falseRow, P0: falseRow, P1: falseRow, V2: v2 }, transferV2: v2 };
  expect(blindInput(publicDialogue).dialogue.map(({ ref }) => ref)).toEqual(["#1", "#2", "#3"]);
  expect(validateBlindJudgement(raw, publicDialogue).endpoint.status).toBe("true");
  expect(
    validateBlindJudgement(
      {
        ...raw,
        transferV2: {
          ...v2,
          anchors: { ...v2.anchors, response: { ref: "#3", quote: "fabricated" } },
        },
      },
      publicDialogue,
    ).endpoint.status,
  ).toBe("unjudgeable");
});
