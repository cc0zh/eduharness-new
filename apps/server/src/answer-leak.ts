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
  /(?:因此|所以|最终(?:答案|结果)?|正确(?:答案|选项)|答案|结果|解得|等于|\b(?:the )?(?:final )?(?:answer|result)\s+(?:is|was)\b|\b(?:answer|result)\s*:|\bequals\b|=)\s*[:是为]?\s*/giu;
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
  ma: ["current", 1n],
  毫安培: ["current", 1n],
  毫安: ["current", 1n],
  a: ["current", 1000n],
  amp: ["current", 1000n],
  amps: ["current", 1000n],
  ampere: ["current", 1000n],
  amperes: ["current", 1000n],
  安培: ["current", 1000n],
  安: ["current", 1000n],
};
const hanDigits = "零〇一二两三四五六七八九";
const hanInteger = `[${hanDigits}十百千万亿]+`;
const arabic = String.raw`[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?(?:\s*\/\s*\d+)?`;
const han = `[正负+-]?${hanInteger}(?:点[${hanDigits}]+)?`;
const number = `(?:${arabic}|${han})`;
const unit = [...Object.keys(units).sort((a, b) => b.length - a.length), "%"].join("|");
const quantity = new RegExp(
  `(?<![a-z\\d.,/+\\-${hanDigits}十百千万亿点正负])(${number})\\s*(${unit})(?![a-z\\d])`,
  "gu",
);
const whole = new RegExp(`^(${number})\\s*(${unit})?$`, "u");
const leading = new RegExp(`^(${number})(?![\\d/a-z${hanDigits}十百千万亿点]|[.,]\\d)`, "u");
const leadingUnit = new RegExp(`^\\s*(${unit})(?![a-z\\d])`, "u");
const hanValue = Object.fromEntries(
  [...hanDigits].map((char, index) => [char, [0, 0, 1, 2, 2, 3, 4, 5, 6, 7, 8, 9][index]]),
);
const placeValue: Readonly<Record<string, bigint>> = {
  十: 10n,
  百: 100n,
  千: 1000n,
  万: 10000n,
  亿: 100000000n,
};

function chineseInteger(input: string): bigint {
  if ([...input].every((char) => char in hanValue))
    return BigInt([...input].map((char) => hanValue[char]).join(""));
  for (const scale of ["亿", "万"]) {
    const index = input.indexOf(scale);
    if (index >= 0)
      return (
        chineseInteger(input.slice(0, index)) * placeValue[scale] +
        chineseInteger(input.slice(index + 1))
      );
  }
  let total = 0n;
  let digit: bigint | undefined;
  for (const char of input) {
    if (char in hanValue) digit = BigInt(hanValue[char]);
    else {
      total += (digit ?? 1n) * placeValue[char];
      digit = undefined;
    }
  }
  return total + (digit ?? 0n);
}

function value(numberText: string, suffix?: string) {
  if (numberText.length > 64) return;
  const sign = /^[-负]/u.test(numberText) ? -1n : 1n;
  const unsigned = numberText.replace(/^[-+正负]/u, "").replace(/[,\s]/gu, "");
  const [dimension, factor] = suffix && suffix !== "%" ? units[suffix] : ["scalar", 1n];
  let numerator: bigint;
  let denominator: bigint;
  if (/^\d|^\./u.test(unsigned)) {
    const [raw, divisor = "1"] = unsigned.split("/");
    const [coefficient, exponent = "0"] = raw.split("e");
    const power = Number(exponent);
    if (!Number.isSafeInteger(power) || Math.abs(power) > 100) return;
    const [integer, fraction = ""] = coefficient.split(".");
    numerator = BigInt(`${integer}${fraction}`) * 10n ** BigInt(Math.max(0, power));
    denominator = BigInt(divisor) * 10n ** BigInt(fraction.length + Math.max(0, -power));
  } else {
    const [integer, fraction = ""] = unsigned.split("点");
    denominator = 10n ** BigInt(fraction.length);
    numerator =
      chineseInteger(integer) * denominator +
      BigInt([...fraction].map((char) => hanValue[char]).join("") || "0");
  }
  if (denominator === 0n) return;
  return {
    dimension,
    denominator: denominator * (suffix === "%" ? 100n : 1n),
    numerator: sign * numerator * factor,
  };
}

function numeric(text: string) {
  const match = whole.exec(text.trim().replace(/[。.!！?？;；]+$/u, ""));
  return match && value(match[1], match[2]);
}

function clauses(text: string) {
  return [text, ...sentenceBounds(text).map(({ start, end }) => text.slice(start, end))];
}

const given = /(?:已知|给定|假设|设定|令\s*\w|\b(?:given|assume|let|suppose)\b)/u;
const choice = /(?:^|[\s:。；;,])(?:(?:应该|应)?选择?|choose|pick|select)\s*/gu;
const correctChoice =
  /^\s*(?:项|选项)?\s*(?:就是正确(?:的|选项)?|就对了|是对的|是正确(?:的)?|正确(?:答案)?|is\s+(?:(?:the\s+)?correct(?:\s+(?:answer|option))?|right)\b)/u;
const alternatives = /^\s*(?:[?？、]|(?:和|或|与|还是)|\b(?:and|or|to)\b)/u;
const choiceEnd = /^\s*[)）]?(?:\s*[。.!！]*\s*$|\s*[,，]\s*(?:因为|理由|because\b))/u;

function affirmsChoice(tail: string) {
  const verdict = correctChoice.exec(tail);
  return !!verdict && !/^\s*(?:吗|么|[?？]|还是|\bor\b)/u.test(tail.slice(verdict[0].length));
}

function assertedValues(text: string) {
  return clauses(text).flatMap((clause) =>
    [...clause.matchAll(assertion)].flatMap((match) => {
      const prefix =
        clause
          .slice(0, match.index)
          .split(/[。;；，,]/u)
          .at(-1) ?? "";
      if (given.test(prefix)) return [];
      return [clause.slice(match.index + match[0].length).replace(/^[(（]\s*/u, "")];
    }),
  );
}

function assertChoice(source: string, option: string) {
  if (source.trim().replace(/[。!.！]+$/u, "") === option) return true;
  if (
    assertedValues(source).some(
      (value) => value.startsWith(option) && choiceEnd.test(value.slice(1)),
    )
  )
    return true;
  for (const clause of clauses(source)) {
    for (const match of clause.matchAll(
      /(?<![\p{Script=Latin}\d])([a-z])(?![\p{Script=Latin}\d])/gu,
    )) {
      if (match[1] === option && affirmsChoice(clause.slice(match.index + 1))) return true;
    }
    for (const match of clause.matchAll(choice)) {
      const rest = clause.slice(match.index + match[0].length);
      if (
        rest.startsWith(option) &&
        (choiceEnd.test(rest.slice(1)) || affirmsChoice(rest.slice(1)))
      )
        return true;
    }
  }
  return false;
}

function matchAnswer(candidate: string, answer: string): MatchKind | undefined {
  const raw = answer.trim();
  if (!raw) return;
  const source = normalize(candidate);
  const target = normalize(raw);
  if (/^[a-z]$/u.test(target)) return assertChoice(source, target) ? "normalized" : undefined;
  const bareValue = numeric(target);
  // The sentence segmenter can turn a list of numbered options into individual
  // spans. For bare scalars, an isolated option line is not an answer assertion.
  if (
    candidate.trim() === raw ||
    (bareValue?.dimension !== "scalar" && isExactPassage(candidate, raw))
  )
    return "exact";
  const expected = bareValue || target.split(assertion).slice(1).map(numeric).find(Boolean);
  if (expected) {
    const equal = (actual: ReturnType<typeof value> | null) =>
      actual?.dimension === expected.dimension &&
      actual.numerator * expected.denominator === expected.numerator * actual.denominator;
    if (equal(numeric(source))) return "quantity";
    for (const [, n, u] of source.matchAll(quantity)) {
      if (equal(value(n, u))) return "quantity";
    }
    // Short scalars in prose require a conclusion, not an option label or given.
    for (const asserted of assertedValues(source)) {
      const n = leading.exec(asserted)?.[1];
      if (!n) continue;
      const tail = asserted.slice(n.length);
      if (!alternatives.test(tail) && equal(value(n, leadingUnit.exec(tail)?.[1])))
        return "quantity";
    }
    for (const clause of clauses(source)) {
      for (const match of clause.matchAll(choice)) {
        const rest = clause.slice(match.index + match[0].length);
        const n = leading.exec(rest)?.[1];
        if (
          n &&
          (choiceEnd.test(rest.slice(n.length)) || affirmsChoice(rest.slice(n.length))) &&
          equal(value(n))
        )
          return "quantity";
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
