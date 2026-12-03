import { createModels } from "@earendil-works/pi-ai";
import { expect, it, vi } from "vitest";
import { LiveBudget } from "../../apps/server/src/live-budget.js";
import { validateJudgements, validateTransfer } from "./anchors.js";
import { createJudge, JUDGE_MODEL, prepareRubric } from "./judge.js";
import { evidenceCatalog } from "./passages.js";

const messages = [
  { id: "1", role: "learner", text: "旧规则。举例。" },
  { id: "2", role: "teacher", text: "试个新题。改变条件。" },
  { id: "3", role: "learner", text: "解释新的结果。" },
  { id: "4", role: "teacher", text: "核对新的结果。" },
] as const;
const catalog = evidenceCatalog(messages);
const at = (passage: string) => ({ passage });

vi.mock("@earendil-works/pi-ai", async (importOriginal) => {
  const original = await importOriginal<typeof import("@earendil-works/pi-ai")>();
  return { ...original, createModels: vi.fn(original.createModels) };
});

it("selects the default or the requested registered OpenRouter model", () => {
  try {
    vi.stubEnv("EVAL_JUDGE_MODEL", "  ");
    expect(createJudge("unused").model.id).toBe(JUDGE_MODEL);
    vi.stubEnv("EVAL_JUDGE_MODEL", " openai/gpt-4.1-mini ");
    expect(createJudge("unused").model.id).toBe("openai/gpt-4.1-mini");
    vi.stubEnv("EVAL_JUDGE_MODEL", "not-a-registered-model");
    expect(() => createJudge("unused")).toThrow("missing from the pi-ai registry");
  } finally {
    vi.unstubAllEnvs();
  }
});

it("offers fixed judgment keys and limits each span endpoint to its historical role", () => {
  const { tool, decode } = prepareRubric("verification_or_transfer", catalog);
  const { properties } = tool.parameters;
  expect(tool.parameters).toMatchObject({
    required: ["V1", "V2", "transferV2"],
    additionalProperties: false,
  });
  expect(Object.keys(properties.transferV2.properties)).toEqual(["status", "response", "prompt"]);
  expect(properties.transferV2).toMatchObject({
    additionalProperties: false,
    properties: {
      prompt: {
        anyOf: [
          {
            properties: {
              passage: { enum: ["#2", "#2.1", "#2.2", "#4", "#4.1"] },
              through: { enum: ["#2.1", "#2.2", "#4.1"] },
            },
            additionalProperties: false,
          },
          { type: "null" },
        ],
      },
      response: {
        anyOf: [
          {
            properties: {
              passage: { enum: ["#1", "#1.1", "#1.2", "#3", "#3.1"] },
              through: { enum: ["#1.1", "#1.2", "#3.1"] },
            },
          },
          { type: "null" },
        ],
      },
    },
  });
  const v2 = { status: "yes", prompt: { passage: "#2.1", through: "#2.2" }, response: at("#3") };
  const { raw, transfer } = decode({
    V1: { status: "yes", prompt: at("#2") },
    V2: v2,
    transferV2: v2,
  });
  const checked = validateJudgements(raw, messages);
  expect(validateTransfer(transfer, messages, checked.V2)).toMatchObject({
    status: "true",
    anchors: { prompt: { ref: "#2", quote: messages[1].text } },
  });
  const bad = decode({ V2: v2, transferV2: { ...v2, response: at("#4"), reply: at("#3") } });
  expect(validateTransfer(bad.transfer, messages, checked.V2)).toMatchObject({
    status: "unjudgeable",
    reason: "anchor_violation",
    issues: expect.arrayContaining(["response: expected learner", "unknown anchor slot"]),
  });
});

it("compliance: quote — the grading entry point cannot pass a fake judge's cross-message citation", async () => {
  vi.stubEnv("EVAL_JUDGE_MODEL", "");
  try {
    const models = createModels();
    vi.mocked(createModels).mockReturnValueOnce(models);
    const judge = createJudge("unused");
    const complete = vi.spyOn(models, "completeSimple").mockResolvedValue({
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "evidence",
          name: "submit_rubric",
          arguments: {
            V2: { status: "yes", prompt: at("#2"), response: at("#3") },
            transferV2: {
              status: "yes",
              prompt: { passage: "#2.1", through: "#4.1" },
              response: at("#3"),
            },
          },
        },
      ],
      stopReason: "toolUse",
      api: judge.model.api,
      provider: judge.model.provider,
      model: judge.model.id,
      timestamp: 0,
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    });
    const result = await judge.grade(messages, new LiveBudget(judge.model));
    expect(complete).toHaveBeenCalled();
    expect(result.judgements.V2.status).toBe("true");
    expect(result.transferV2).toMatchObject({ status: "unjudgeable", reason: "anchor_violation" });
  } finally {
    vi.unstubAllEnvs();
  }
});

it("copies one source anchor for shared Yes slots but never fills or forgives a malformed verdict", () => {
  const m = prepareRubric("misconception_repair", catalog);
  expect(Object.keys(m.tool.parameters.properties.M2.properties)).toEqual(["status", "repair"]);
  const misconception = { status: "yes", misconception: at("#1") };
  const repair = { status: "yes", repair: at("#3") };
  const result = validateJudgements(
    m.decode({ M0: misconception, M2: repair, M3: { status: "no" } }).raw,
    messages,
  );
  expect(result.M0.status).toBe("true");
  expect(result.M2).toMatchObject({
    status: "true",
    anchors: { misconception: { ref: "#1", quote: messages[0].text } },
  });
  expect(result.M3).toEqual({ status: "false", anchors: {} });
  const drifting = validateJudgements(
    m.decode({ M0: misconception, M2: { ...repair, misconception: at("#3") } }).raw,
    messages,
  );
  expect(drifting.M2).toMatchObject({ status: "unjudgeable", reason: "anchor_violation" });
  const r = prepareRubric("representation_pivot", catalog);
  expect(Object.keys(r.tool.parameters.properties.R1.properties)).toEqual(["status", "newFrame"]);
  expect(Object.keys(r.tool.parameters.properties.R2.properties)).toEqual(["status", "uptake"]);
  const badSource = r.decode({
    R0: { status: "yes", oldFrame: at("#1"), blocked: at("#3") },
    R1: { status: "yes", newFrame: at("#4") },
  });
  expect(validateJudgements(badSource.raw, messages).R1).toMatchObject({
    status: "unjudgeable",
    reason: "anchor_violation",
  });
});
