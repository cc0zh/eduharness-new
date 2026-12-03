import { createModels, type Tool } from "@earendil-works/pi-ai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import type { LiveBudget } from "../../apps/server/src/live-budget.js";
import type { EvalTranscriptMessage } from "../../packages/core/src/index.js";
import type { DimensionId, EvidenceRole } from "../../packages/core/src/rubric/items.js";
import {
  activeDimensions,
  type ItemId,
  itemsForDimension,
  judgeEvidenceFor,
  sharedEvidenceFor,
} from "./active-rubric.js";
import {
  type Judgement,
  type Judgements,
  unavailable,
  validateJudgements,
  validateTransfer,
} from "./anchors.js";
import { evidenceCatalog } from "./passages.js";
import { buildBinaryJudgePrompt } from "./prompts.js";

// Engineering trials only; the preregistered judge has its own configuration.
export const JUDGE_MODEL = "qwen/qwen3.5-flash-02-23";
const MAX_OUTPUT = 1536;

const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

type Catalog = ReturnType<typeof evidenceCatalog>;
type OwnEvidence = ReturnType<typeof judgeEvidenceFor>;

export function prepareRubric(dimension: DimensionId, catalog: Catalog) {
  const items = itemsForDimension(dimension);
  const rows = new Map<ItemId | "transferV2", OwnEvidence>(
    items.map((item) => [item.itemId, judgeEvidenceFor(item)]),
  );
  const v2 = rows.get("V2");
  if (v2) rows.set("transferV2", v2);
  const span = (role: EvidenceRole) => {
    const passageIds = catalog.idsFor(role);
    const sentenceIds = catalog.idsFor(role, true);
    const empty = { type: "null" };
    return passageIds.length
      ? {
          anyOf: [
            {
              type: "object",
              properties: {
                passage: { type: "string", enum: passageIds },
                ...(sentenceIds.length ? { through: { type: "string", enum: sentenceIds } } : {}),
              },
              required: ["passage"],
              additionalProperties: false,
            },
            empty,
          ],
        }
      : empty;
  };
  const byRole = { learner: span("learner"), teacher: span("teacher") };
  const properties = Object.fromEntries(
    [...rows].map(([id, slots]) => [
      id,
      {
        type: "object",
        properties: {
          status: { type: "string", enum: ["yes", "no", "unjudgeable"] },
          ...Object.fromEntries(slots.map(([slot, role]) => [slot, byRole[role]])),
        },
        required: ["status"],
        additionalProperties: false,
      },
    ]),
  );
  const tool = {
    name: "submit_rubric",
    description: `Submit evidence decisions for ${[...rows.keys()].join(", ")}.`,
    parameters: {
      type: "object",
      properties,
      required: [...rows.keys()],
      additionalProperties: false,
    },
  } satisfies Tool;
  const decodeSpan = (value: unknown) => {
    if (value === null) return null;
    const ref = object(value);
    return ref && Object.keys(ref).every((key) => key === "passage" || key === "through")
      ? (catalog.resolve(ref.passage, ref.through) ?? {})
      : {};
  };
  return {
    tool,
    itemIds: items.map(({ itemId }) => itemId),
    decode(args: Record<string, unknown>) {
      const checked = new Map<
        ItemId | "transferV2",
        { status: unknown; anchors: Record<string, unknown> }
      >();
      for (const [id, slots] of rows) {
        const row = object(args[id]);
        if (!row) continue;
        // Pass off-schema keys through as invalid anchors rather than silently
        // dropping them if a provider does not enforce additionalProperties.
        const anchors = Object.fromEntries(
          Object.entries(row)
            .filter(([key]) => key !== "status")
            .map(([key, value]) => [
              key,
              slots.some(([slot]) => slot === key) ? decodeSpan(value) : {},
            ]),
        );
        if (row.status === "yes" && id !== "transferV2") {
          for (const [slot, source] of Object.entries(sharedEvidenceFor(id))) {
            const parent = object(args[source]);
            if (
              !Object.hasOwn(anchors, slot) &&
              parent?.status === "yes" &&
              Object.hasOwn(parent, slot)
            ) {
              anchors[slot] = decodeSpan(parent[slot]);
            }
          }
        }
        checked.set(id, {
          status: row.status === "yes" ? "true" : row.status === "no" ? "false" : row.status,
          anchors,
        });
      }
      const transfer = checked.get("transferV2");
      checked.delete("transferV2");
      return { raw: Object.fromEntries(checked), transfer };
    },
  };
}

export type GradedLesson = { judgements: Judgements; transferV2: Judgement };

export function createJudgeClient(defaultModel = JUDGE_MODEL) {
  const models = createModels();
  models.setProvider(openrouterProvider());
  const model = models.getModel("openrouter", process.env.EVAL_JUDGE_MODEL?.trim() || defaultModel);
  if (!model) throw new Error("Configured judge is missing from the pi-ai registry.");
  return { models, model };
}

export function createJudge(apiKey: string) {
  const { models, model } = createJudgeClient();
  return {
    model,
    async grade(
      messages: readonly EvalTranscriptMessage[],
      budget: LiveBudget,
      signal?: AbortSignal,
    ): Promise<GradedLesson> {
      const catalog = evidenceCatalog(messages);
      const dialogue = JSON.stringify(catalog.dialogue);
      const judgements = unavailable("missing_judgement");
      let transferV2: Judgement = judgements.V2;
      for (const dimension of activeDimensions) {
        const rubric = prepareRubric(dimension, catalog);
        const { itemIds, tool } = rubric;
        const includeTransfer = dimension === "verification_or_transfer";
        let decoded: ReturnType<typeof rubric.decode> | undefined;
        let failure = budget.stopped ? unavailable("budget") : undefined;
        if (!failure) {
          const options = {
            apiKey,
            maxTokens: MAX_OUTPUT,
            maxRetries: 0,
            timeoutMs: 60_000,
            signal,
          };
          const charge = budget.request("judge", MAX_OUTPUT, options, model);
          try {
            const response = await models.completeSimple(
              model,
              {
                systemPrompt: buildBinaryJudgePrompt(dimension),
                tools: [tool],
                messages: [{ role: "user", content: dialogue, timestamp: Date.now() }],
              },
              { ...options, fetch: charge.fetch },
            );
            charge.settle(response.usage);
            const calls = response.content.filter((part) => part.type === "toolCall");
            if (
              response.stopReason !== "toolUse" ||
              calls.length !== 1 ||
              calls[0].name !== tool.name
            ) {
              failure = unavailable(budget.stopped ? "budget" : "technical_failure");
            } else {
              decoded = rubric.decode(calls[0].arguments);
            }
          } catch {
            failure = unavailable(budget.stopped ? "budget" : "technical_failure");
          }
        }
        const checked = failure ?? validateJudgements(decoded?.raw, messages);
        for (const id of itemIds) judgements[id] = checked[id];
        if (includeTransfer)
          transferV2 = failure?.V2 ?? validateTransfer(decoded?.transfer, messages, checked.V2);
      }
      return { judgements, transferV2 };
    },
  };
}
