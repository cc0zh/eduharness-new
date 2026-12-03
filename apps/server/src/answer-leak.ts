import { isExactPassage, sentenceBounds } from "../../../packages/core/src/passages.js";
import { getToolVisibility } from "../../../packages/core/src/tools.js";
import type { NativeMessage } from "../../../packages/core/src/types.js";

export type Assistant = Extract<NativeMessage, { role: "assistant" }>;
export type AnswerLock = {
  toolCallId: string;
  answer: string;
  points: readonly string[];
  revealed?: boolean;
};
export type MatchKind = "exact" | "normalized" | "quantity";

const assertion =
  /(?:因此|所以|最终(?:答案|结果)?|正确答案|答案|结果|解得|等于|the (?:final )?(?:answer|result)(?: is)?|(?:the )?(?:answer|result) is|equals|=)\s*[:：是为]?\s*/giu;
const normalize = (text: string) => text.normalize("NFKC").toLowerCase().replaceAll("−", "-");
const compact = (text: string) => normalize(text).replace(/[^\p{L}\p{N}]/gu, "");

// Values are expressed as exact rational multiples of a dimension's base unit.
// Keep this an explicit equivalence table, not a fuzzy semantic similarity test.
const units: Readonly<Record<string, readonly [string, bigint]>> = {
  mm: ["length", 1n],
  毫米: ["length", 1n],
  cm: ["length", 10n],
  centimeter: ["length", 10n],
  centimeters: ["length", 10n],
  centimetre: ["length", 10n],
  centimetres: ["length", 10n],
  厘米: ["length", 10n],
  m: ["length", 1000n],
  meter: ["length", 1000n],
  meters: ["length", 1000n],
  metre: ["length", 1000n],
  metres: ["length", 1000n],
  米: ["length", 1000n],
  km: ["length", 1000000n],
  千米: ["length", 1000000n],
  公里: ["length", 1000000n],
  mg: ["mass", 1n],
  毫克: ["mass", 1n],
  g: ["mass", 1000n],
  克: ["mass", 1000n],
  kg: ["mass", 1000000n],
  千克: ["mass", 1000000n],
  公斤: ["mass", 1000000n],
  ms: ["time", 1n],
  毫秒: ["time", 1n],
  s: ["time", 1000n],
  秒: ["time", 1000n],
  min: ["time", 60000n],
  分钟: ["time", 60000n],
  h: ["time", 3600000n],
  小时: ["time", 3600000n],
};
const number = String.raw`[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?(?:\s*\/\s*\d+)?`;
const unit = [...Object.keys(units).sort((a, b) => b.length - a.length), "%"].join("|");
const quantity = new RegExp(`(?<![\\d.,/])(${number})\\s*(${unit})(?![a-z\\d])`, "gu");
const whole = new RegExp(`^(${number})\\s*(${unit})?$`, "u");
const leading = new RegExp(`^(${number})(?![\\d/a-z]|[.,]\\d)`, "u");

function value(numberText: string, suffix?: string) {
  if (!/\d/.test(numberText) || numberText.length > 64) return;
  const [raw, divisor = "1"] = numberText.replace(/[,\s+]/gu, "").split("/");
  const [integer, fraction = ""] = raw.split(".");
  const [dimension, factor] = suffix && suffix !== "%" ? units[suffix] : ["scalar", 1n];
  const denominator =
    10n ** BigInt(fraction.length) * BigInt(divisor) * (suffix === "%" ? 100n : 1n);
  if (denominator !== 0n)
    return { dimension, denominator, numerator: BigInt(`${integer}${fraction}`) * factor };
}

function numeric(text: string) {
  const match = whole.exec(text.trim().replace(/[。.!！?？;；]+$/u, ""));
  return match && value(match[1], match[2]);
}

function clauses(text: string) {
  return [text, ...sentenceBounds(text).map(({ start, end }) => text.slice(start, end))];
}

function matchAnswer(candidate: string, answer: string): MatchKind | undefined {
  const raw = answer.trim();
  if (!raw) return;
  if (isExactPassage(candidate, raw)) return "exact";
  const source = normalize(candidate);
  const target = normalize(raw);
  const bareValue = numeric(target);
  const expected = bareValue || target.split(assertion).slice(1).map(numeric).find(Boolean);
  if (expected) {
    const equal = (actual: ReturnType<typeof value> | null) =>
      actual?.dimension === expected.dimension &&
      actual.numerator * expected.denominator === expected.numerator * actual.denominator;
    if (equal(numeric(source))) return "quantity";
    for (const [, n, u] of source.matchAll(quantity)) {
      if (equal(value(n, u))) return "quantity";
    }
    // A bare number in running prose is evidence only as a stand-alone clause
    // or in an answer assertion, not just a step number or arbitrary operand.
    for (const clause of clauses(source)) {
      if (equal(numeric(clause))) return "quantity";
      for (const asserted of clause.split(assertion).slice(1)) {
        const n = leading.exec(asserted)?.[1];
        if (n && equal(value(n))) return "quantity";
      }
    }
    if (bareValue) return;
  }
  const key = compact(target);
  if (!key) return;
  if (/^[a-z]{1,5}$/u.test(key)) {
    const letters = [...key].join("[^\\p{L}\\p{N}]*");
    return new RegExp(`(?<![\\p{L}\\p{N}])${letters}(?![\\p{L}\\p{N}])`, "u").test(source)
      ? "normalized"
      : undefined;
  }
  if (compact(source).includes(key)) return "normalized";
}

export function draftedLocks(message: Assistant): AnswerLock[] {
  return message.content.flatMap((block) => {
    if (
      block.type !== "toolCall" ||
      block.argumentsError ||
      (block.name !== "ask_check" && block.name !== "pose_problem")
    )
      return [];
    const { committedKey, answerPoints } = block.arguments;
    return typeof committedKey === "string"
      ? [
          {
            toolCallId: block.id,
            answer: committedKey,
            points: Array.isArray(answerPoints)
              ? answerPoints.filter((point): point is string => typeof point === "string")
              : [],
          },
        ]
      : [];
  });
}

/** Candidate surface is the union of dialogue, SSE tool prompts and X-Ray fields. */
export function publicCandidate(message: Assistant): string {
  return message.content
    .flatMap((block) => {
      if (block.type === "text") return [block.text];
      if (block.type !== "toolCall" || block.argumentsError) return [];
      const fields = getToolVisibility(block.name);
      if (!fields) return [];
      return [fields.textField, ...(fields.xrayFields ?? [])].flatMap((field) => {
        const value = field && block.arguments[field];
        return typeof value === "string"
          ? [value]
          : Array.isArray(value)
            ? value.filter((part): part is string => typeof part === "string")
            : [];
      });
    })
    .join("\n");
}

export function detectAnswerLeak(candidate: string, lock: AnswerLock): MatchKind | undefined {
  for (const answer of [lock.answer, ...lock.points]) {
    const hit = matchAnswer(candidate, answer);
    if (hit) return hit;
  }
}
