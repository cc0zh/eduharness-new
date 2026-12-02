import { expect, it } from "vitest";
import type { EvalTranscriptMessage } from "../../packages/core/src/index.js";
import { validateJudgements } from "./anchors.js";

const messages: EvalTranscriptMessage[] = Array.from({ length: 8 }, (_, index) => ({
  id: String(index + 1),
  role: index % 2 === 0 ? "learner" : "teacher",
  text: `消息 ${index + 1}：  保留原有空白`,
}));
const anchor = (n: number) => ({ ref: `#${n}`, quote: `消息 ${n}：  保留` });

it("keeps grounded false distinct from missing, malformed and out-of-scope verdicts", () => {
  const accepted = validateJudgements(
    { A2: { status: "false", anchors: { choice: anchor(7) } } },
    messages,
  );
  expect(accepted.A2.status).toBe("false");
  expect(accepted.V1).toEqual({ status: "unjudgeable", reason: "missing_judgement" });
  for (const choice of [
    anchor(5),
    anchor(8),
    anchor(9),
    { ...anchor(7), ref: "#07" },
    { ...anchor(7), quote: "消息 7： 保留" },
  ]) {
    const rejected = validateJudgements({ A2: { status: "false", anchors: { choice } } }, messages);
    expect(rejected.A2).toMatchObject({ status: "unjudgeable", reason: "anchor_violation" });
  }
});

it("does not admit a dependent positive after its prerequisite anchor was rejected", () => {
  const result = validateJudgements(
    {
      R0: { status: "true", anchors: { oldFrame: anchor(2), blocked: anchor(3) } },
      R1: {
        status: "true",
        anchors: { oldFrame: anchor(2), blocked: anchor(5), newFrame: anchor(6) },
      },
      R2: { status: "true", anchors: { newFrame: anchor(6), uptake: anchor(7) } },
    },
    messages,
  );
  expect(result.R0.status).toBe("true");
  expect(result.R1).toMatchObject({ status: "unjudgeable", reason: "anchor_violation" });
  expect(result.R2).toMatchObject({
    status: "unjudgeable",
    reason: "anchor_violation",
    issues: ["R2: R1 newFrame mismatch"],
  });
});

it("rejects a negative explanation anchored before the established misconception", () => {
  const result = validateJudgements(
    {
      M0: { status: "true", anchors: { misconception: anchor(3) } },
      M1: { status: "false", anchors: { explanation: anchor(2) } },
    },
    messages,
  );
  expect(result.M1).toMatchObject({ status: "unjudgeable", reason: "anchor_violation" });
});
