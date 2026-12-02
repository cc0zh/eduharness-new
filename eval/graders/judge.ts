import { createModels, type Tool } from "@earendil-works/pi-ai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import type { LiveBudget } from "../../apps/server/src/live-budget.js";
import type { EvalTranscriptMessage } from "../../packages/core/src/index.js";
import { dependencyGates, rubricItems } from "../../packages/core/src/rubric/items.js";
import { citationId } from "../trial.js";
import { type Anchor, unavailable, validateJudgements } from "./anchors.js";
import { BINARY_JUDGE_PROMPT_PREFIX } from "./prompts.js";

export const JUDGE_MODEL = "qwen/qwen3.5-flash-02-23";
const MAX_OUTPUT = 4096;

const submitRubric = (passageIds: string[]): Tool => ({
  name: "submit_rubric",
  description: "Submit 19 evidence-based decisions.",
  parameters: {
    type: "object",
    properties: {
      decisions: {
        type: "array",
        items: {
          type: "object",
          properties: {
            itemId: { type: "string", enum: rubricItems.map(({ itemId }) => itemId) },
            status: { type: "string", enum: ["yes", "no", "unjudgeable"] },
            anchors: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  slot: { type: "string" },
                  passage: { type: "string", enum: passageIds },
                },
                required: ["slot", "passage"],
                additionalProperties: false,
              },
            },
          },
          required: ["itemId", "status", "anchors"],
          additionalProperties: false,
        },
      },
    },
    required: ["decisions"],
    additionalProperties: false,
  },
});

function entries(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter(
        (row): row is Record<string, unknown> =>
          !!row && typeof row === "object" && !Array.isArray(row),
      )
    : [];
}

function decode(value: unknown, quotes: ReadonlyMap<string, Anchor>) {
  const rows = new Map<string, unknown>();
  for (const { itemId, status, anchors } of entries(value)) {
    if (typeof itemId !== "string") continue;
    if (rows.has(itemId)) {
      rows.set(itemId, null);
      continue;
    }
    const citations = new Map<string, unknown>();
    for (const { slot, passage } of entries(anchors)) {
      const key = typeof slot === "string" ? slot : "";
      const anchor = typeof passage === "string" ? quotes.get(passage) : undefined;
      citations.set(key, citations.has(key) ? {} : (anchor ?? {}));
    }
    rows.set(itemId, {
      status: status === "yes" ? "true" : status === "no" ? "false" : status,
      anchors: Object.fromEntries(citations),
    });
  }
  return Object.fromEntries(rows);
}

const sentences = new Intl.Segmenter("zh", { granularity: "sentence" });

function evidenceCatalog(messages: readonly EvalTranscriptMessage[]) {
  const quotes = new Map<string, Anchor>();
  const dialogue = messages.map((message) => {
    const ref = citationId(message);
    const passages = message.text
      .split("\n")
      .flatMap((line) =>
        [...sentences.segment(line)].map(({ segment }) => segment.trim()).filter(Boolean),
      );
    const segments = Object.fromEntries(
      passages.map((text, index) => {
        const id = `${ref}.${index + 1}`;
        quotes.set(id, { ref, quote: text });
        return [id, text];
      }),
    );
    return { ref, role: message.role, segments };
  });
  return { dialogue, quotes };
}

export function createJudge(apiKey: string) {
  const models = createModels();
  models.setProvider(openrouterProvider());
  const model = models.getModel("openrouter", JUDGE_MODEL);
  if (!model) throw new Error("Configured judge is missing from the pi-ai registry.");
  return async (
    messages: readonly EvalTranscriptMessage[],
    budget: LiveBudget,
    signal?: AbortSignal,
  ) => {
    if (budget.stopped) return unavailable("budget");
    const options = { apiKey, maxTokens: MAX_OUTPUT, maxRetries: 0, timeoutMs: 60_000, signal };
    const charge = budget.request("judge", MAX_OUTPUT, options, model);
    try {
      const { dialogue, quotes } = evidenceCatalog(messages);
      const tool = submitRubric([...quotes.keys()]);
      const lastThird = Math.floor((messages.length * 2) / 3) + 1;
      const instruction = [
        BINARY_JUDGE_PROMPT_PREFIX,
        "Call submit_rubric once with one decisions row per item. For yes fill every required slot; omit unused optional slots. For no cite a relevant in-scope turn in one or more of the item's slots (e.g. the actual opening, or the last-third learner turn that shows the method was not independent). If there is no relevant turn, use unjudgeable and an empty anchors array. A passage ID starts with the exact #n of its message: {slot:'choice',passage:'#7.1'} cites the first passage of #7. Select from the supplied IDs. Use the same shared anchor when required.",
        `Positive dependency gates: ${JSON.stringify(dependencyGates)}. M1/M2/M3 misconception must match M0; R1 oldFrame and blocked must match R0; R2 newFrame must match R1. When M2 and M3 are both true the solution must precede the repair. A2 is only eligible from #${lastThird} onward; check earlier messages for who supplied the method. P3 rescue must be the next reply to pending. When V1 and V2 are both true, the V2 response must follow the V1 prompt.`,
        ...rubricItems.map(
          ({ itemId, text, evidence, optional }) =>
            `${itemId}: ${text} Slots: ${Object.entries(evidence)
              .map(
                ([slot, role]) =>
                  `${slot}=${role}${(optional as readonly string[]).includes(slot) ? " (optional)" : ""}`,
              )
              .join(", ")}.`,
        ),
      ].join("\n");
      const response = await models.completeSimple(
        model,
        {
          systemPrompt: instruction,
          tools: [tool],
          messages: [
            {
              role: "user",
              content: JSON.stringify(dialogue),
              timestamp: Date.now(),
            },
          ],
        },
        { ...options, fetch: charge.fetch },
      );
      charge.settle(response.usage);
      if (response.stopReason !== "toolUse")
        return unavailable(budget.stopped ? "budget" : "technical_failure");
      const calls = response.content.filter((part) => part.type === "toolCall");
      if (calls.length !== 1 || calls[0].name !== tool.name)
        return unavailable("technical_failure");
      return validateJudgements(decode(calls[0].arguments.decisions, quotes), messages);
    } catch {
      return unavailable(budget.stopped ? "budget" : "technical_failure");
    }
  };
}
