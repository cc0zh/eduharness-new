import { createModels, type Tool } from "@earendil-works/pi-ai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import type { LiveBudget } from "../../apps/server/src/live-budget.js";
import type { EvalTranscriptMessage } from "../../packages/core/src/index.js";
import { activeDimensions, itemsForDimension } from "./active-rubric.js";
import {
  type Judgement,
  type Judgements,
  unavailable,
  validateJudgements,
  validateTransfer,
} from "./anchors.js";
import { evidenceCatalog } from "./passages.js";
import { buildBinaryJudgePrompt } from "./prompts.js";

export const JUDGE_MODEL = "qwen/qwen3.5-flash-02-23";
const MAX_OUTPUT = 1536;

function submitRubric(itemIds: string[], passageIds: string[], includeTransfer: boolean): Tool {
  const anchor = {
    type: "object",
    properties: {
      slot: { type: "string" },
      passage: { type: "string", enum: passageIds },
      through: { type: "string", enum: passageIds },
    },
    required: ["slot", "passage"],
    additionalProperties: false,
  };
  const fields = {
    status: { type: "string", enum: ["yes", "no", "unjudgeable"] },
    anchors: { anyOf: [{ type: "array", items: anchor }, { type: "null" }] },
  };
  return {
    name: "submit_rubric",
    description: `Submit evidence decisions for ${itemIds.join(", ")}${includeTransfer ? " and the separate transferV2 decision" : ""}.`,
    parameters: {
      type: "object",
      properties: {
        decisions: {
          type: "array",
          items: {
            type: "object",
            properties: { itemId: { type: "string", enum: itemIds }, ...fields },
            required: ["itemId", "status", "anchors"],
            additionalProperties: false,
          },
        },
        ...(includeTransfer
          ? {
              transferV2: {
                type: "object",
                properties: fields,
                required: ["status", "anchors"],
                additionalProperties: false,
              },
            }
          : {}),
      },
      required: includeTransfer ? ["decisions", "transferV2"] : ["decisions"],
      additionalProperties: false,
    },
  };
}

const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

function decodeRow(row: Record<string, unknown>, catalog: ReturnType<typeof evidenceCatalog>) {
  const citations = new Map<string, unknown>();
  if (Array.isArray(row.anchors))
    for (const value of row.anchors) {
      const citation = object(value);
      const key = typeof citation?.slot === "string" ? citation.slot : "";
      citations.set(
        key,
        citations.has(key) ? {} : (catalog.resolve(citation?.passage, citation?.through) ?? {}),
      );
    }
  return {
    status: row.status === "yes" ? "true" : row.status === "no" ? "false" : row.status,
    anchors: Array.isArray(row.anchors)
      ? Object.fromEntries(citations)
      : row.anchors === null
        ? null
        : undefined,
  };
}

export type GradedLesson = { judgements: Judgements; transferV2: Judgement };

export function createJudge(apiKey: string) {
  const models = createModels();
  models.setProvider(openrouterProvider());
  const model = models.getModel("openrouter", JUDGE_MODEL);
  if (!model) throw new Error("Configured judge is missing from the pi-ai registry.");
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
        const items = itemsForDimension(dimension).map(({ itemId }) => itemId);
        const includeTransfer = dimension === "verification_or_transfer";
        const raw: Record<string, unknown> = {};
        let transfer: unknown;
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
          const tool = submitRubric(items, catalog.ids, includeTransfer);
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
              const args = calls[0].arguments;
              if (Array.isArray(args.decisions))
                for (const value of args.decisions) {
                  const row = object(value);
                  const id = items.find((item) => item === row?.itemId);
                  if (id && row) raw[id] = Object.hasOwn(raw, id) ? null : decodeRow(row, catalog);
                }
              const extra = object(args.transferV2);
              if (extra && includeTransfer) transfer = decodeRow(extra, catalog);
            }
          } catch {
            failure = unavailable(budget.stopped ? "budget" : "technical_failure");
          }
        }
        const checked = failure ?? validateJudgements(raw, messages);
        for (const id of items) judgements[id] = checked[id];
        if (includeTransfer)
          transferV2 = failure?.V2 ?? validateTransfer(transfer, messages, checked.V2);
      }
      return { judgements, transferV2 };
    },
  };
}
