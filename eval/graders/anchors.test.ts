import { expect, it } from "vitest";
import type { EvalTranscriptMessage } from "../../packages/core/src/index.js";
import { validateJudgements, validateTransfer } from "./anchors.js";
import { evidenceCatalog } from "./passages.js";

const messages: EvalTranscriptMessage[] = Array.from({ length: 8 }, (_, index) => ({
  id: String(index + 1),
  role: index % 2 === 0 ? "learner" : "teacher",
  text: `消息 ${index + 1}。\n  第二句。第三句。`,
}));
const anchor = (n: number) => ({ ref: `#${n}`, quote: messages[n - 1].text });

it("admits anchorless false but rejects malformed, role, range, and non-verbatim citations", () => {
  const accepted = validateJudgements(
    {
      P1: { status: "false", anchors: [] },
      P3: { status: "false", anchors: null },
      A2: { status: "true" },
    },
    messages,
  );
  expect(accepted.P1.status).toBe("false");
  expect(accepted.P3.status).toBe("false");
  expect(Object.keys(accepted)).toHaveLength(13);
  expect(accepted).not.toHaveProperty("A2");
  expect(accepted.V1).toEqual({ status: "unjudgeable", reason: "missing_judgement" });
  for (const opening of [
    anchor(1),
    anchor(4),
    { ...anchor(2), ref: "#02" },
    { ...anchor(2), ref: "#9" },
    { ...anchor(2), quote: "消息 2。 第二句。" },
  ]) {
    expect(
      validateJudgements({ P1: { status: "false", anchors: { opening } } }, messages).P1,
    ).toMatchObject({ status: "unjudgeable", reason: "anchor_violation" });
  }
});

it("compliance: quote — resolves a whole message or exact in-message range without dropping whitespace", () => {
  const catalog = evidenceCatalog(messages);
  expect(catalog.resolve("#2", undefined)).toEqual(anchor(2));
  const span = catalog.resolve("#2.1", "#2.2");
  expect(span).toEqual({ ref: "#2", quote: "消息 2。\n  第二句。" });
  expect(catalog.resolve("#2.1", "#4.2")).toBeUndefined();
  const v2 = validateJudgements(
    { V2: { status: "true", anchors: { response: anchor(3) } } },
    messages,
  ).V2;
  expect(
    validateTransfer(
      { status: "true", anchors: { prompt: span, response: anchor(3) } },
      messages,
      v2,
    ).status,
  ).toBe("true");
  expect(validateTransfer(v2, messages, v2)).toMatchObject({
    status: "unjudgeable",
    reason: "anchor_violation",
  });
});

it("compliance: quote — parsed positive judgments cannot pass on invalid evidence", () => {
  const pass = { prompt: anchor(4), response: anchor(5) };
  const validate = (anchors: unknown, transcript = messages) =>
    validateJudgements(JSON.parse(JSON.stringify({ V2: { status: "true", anchors } })), transcript)
      .V2;
  expect(validate(pass).status).toBe("true");
  for (const anchors of [
    { ...pass, response: { ...pass.response, quote: "" } },
    { ...pass, response: { ...pass.response, quote: `${anchor(5).quote}${anchor(6).quote}` } },
    { ...pass, response: { ...pass.response, quote: anchor(3).quote } },
    { ...pass, response: anchor(4) },
    { ...pass, response: { ...pass.response, ref: "#05" } },
    { ...pass, response: { ...pass.response, ref: "#99" } },
    { ...pass, response: anchor(3) },
    { prompt: pass.prompt },
  ]) {
    expect(validate(anchors)).toMatchObject({ status: "unjudgeable", reason: "anchor_violation" });
  }
  expect(validate(pass, [...messages.slice(0, 4), { ...messages[4], id: "05" }])).toEqual({
    status: "unjudgeable",
    reason: "technical_failure",
  });
});

it("does not admit dependent positives after their prerequisite anchor was rejected", () => {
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
  expect(result.R2).toMatchObject({ status: "unjudgeable", reason: "anchor_violation" });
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
