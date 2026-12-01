import { preregistration } from "../preregistration.js";

/** A paired observation. Null means the judgement is unavailable, not zero. */
export type PairedRow<T extends number = number> = {
  caseId: string;
  S: T | null;
  B: T | null;
};

export type ConfidenceInterval = { lower: number; upper: number };
export type BootstrapResult = {
  estimate: number;
  interval: ConfidenceInterval;
  pairedCount: number;
};
export type A2Decision = BootstrapResult & {
  pValue: number;
  win: boolean;
};

const binaryOptions = preregistration.significance.binaryTest;
const bootstrapOptions = preregistration.significance.pairedBootstrap;
const a2Rule = preregistration.significance.a2WinRule;

/** Remove only pairs for which neither arm has a judgement. */
export function dropBothNullPairs<T extends number>(rows: readonly PairedRow<T>[]): PairedRow<T>[] {
  validateCaseIds(rows);
  return rows.filter((row) => row.S !== null || row.B !== null);
}

/** One-sided exact McNemar test, computed as P[Binomial(b+c, .5) >= b]. */
export function exactMcNemar(rows: readonly PairedRow<0 | 1>[]): number {
  validateCaseIds(rows);
  let sOnly = 0;
  let bOnly = 0;
  for (const row of rows) {
    validateBinaryRow(row);
    if (row.S === null || row.B === null) continue;
    if (row.S === 1 && row.B === 0) sOnly += 1;
    if (row.S === 0 && row.B === 1) bOnly += 1;
  }
  const discordant = sOnly + bOnly;
  if (discordant === 0) return 1;
  return binomialUpperTail(discordant, sOnly);
}

/**
 * Deterministic case-level paired bootstrap for mean(S - B). Rows with only one
 * available arm remain part of the input pairing but cannot contribute a delta;
 * both-null pairs are discarded. Each resample draws complete pairs with
 * replacement, preserving the within-case S/B relationship.
 */
export function pairedBootstrap<T extends number>(rows: readonly PairedRow<T>[]): BootstrapResult {
  const retained = dropBothNullPairs(rows);
  const differences = retained
    .filter((row): row is PairedRow<T> & { S: T; B: T } => row.S !== null && row.B !== null)
    .map((row) => row.S - row.B);
  if (differences.length === 0)
    throw new RangeError("paired bootstrap requires at least one complete pair");

  const estimate = mean(differences);
  const random = mulberry32(bootstrapOptions.seed);
  const samples = new Array<number>(bootstrapOptions.resamples);
  for (let i = 0; i < samples.length; i += 1) {
    let total = 0;
    for (let draw = 0; draw < differences.length; draw += 1) {
      total += differences[Math.floor(random() * differences.length)];
    }
    samples[i] = total / differences.length;
  }
  samples.sort((a, b) => a - b);
  const tail = (1 - bootstrapOptions.confidenceLevel) / 2;
  return {
    estimate,
    interval: {
      lower: percentile(samples, tail),
      upper: percentile(samples, 1 - tail),
    },
    pairedCount: differences.length,
  };
}

/** A2 wins only when all three preregistered conditions are met. */
export function decideA2(rows: readonly PairedRow<0 | 1>[]): A2Decision {
  const bootstrap = pairedBootstrap(rows);
  const pValue = exactMcNemar(rows);
  return {
    ...bootstrap,
    pValue,
    win:
      bootstrap.estimate >= a2Rule.deltaSMinusBMinInclusive &&
      pValue < Math.min(binaryOptions.alpha, a2Rule.oneSidedPMaxExclusive) &&
      bootstrap.interval.lower > a2Rule.bootstrapCiLowerMinExclusive,
  };
}

function validateCaseIds<T extends number>(rows: readonly PairedRow<T>[]): void {
  const seen = new Set<string>();
  for (const row of rows) {
    if (typeof row.caseId !== "string" || row.caseId.length === 0) {
      throw new TypeError("caseId must be a non-empty string");
    }
    if (seen.has(row.caseId)) throw new TypeError(`duplicate caseId: ${row.caseId}`);
    seen.add(row.caseId);
    for (const value of [row.S, row.B]) {
      if (value !== null && (typeof value !== "number" || !Number.isFinite(value))) {
        throw new TypeError(`paired values must be finite numbers or null (caseId: ${row.caseId})`);
      }
    }
  }
}

function validateBinaryRow(row: PairedRow<0 | 1>): void {
  if (
    (row.S !== null && row.S !== 0 && row.S !== 1) ||
    (row.B !== null && row.B !== 0 && row.B !== 1)
  ) {
    throw new TypeError(`McNemar values must be 0, 1, or null (caseId: ${row.caseId})`);
  }
}

function binomialUpperTail(n: number, lowerBound: number): number {
  if (lowerBound === 0) return 1;
  if (lowerBound === n) return 2 ** -n;
  const logs: number[] = [];
  let logCombination = 0;
  for (let k = 0; k <= n; k += 1) {
    if (k > 0) logCombination += Math.log(n - k + 1) - Math.log(k);
    if (k >= lowerBound) logs.push(logCombination);
  }
  const maximum = logs.reduce(
    (largest, value) => Math.max(largest, value),
    Number.NEGATIVE_INFINITY,
  );
  const scaledSum = logs.reduce((sum, value) => sum + Math.exp(value - maximum), 0);
  return Math.min(1, Math.exp(maximum + Math.log(scaledSum) - n * Math.LN2));
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function percentile(sorted: readonly number[], probability: number): number {
  const index = (sorted.length - 1) * probability;
  const lowerIndex = Math.floor(index);
  const fraction = index - lowerIndex;
  const lower = sorted[lowerIndex];
  const upper = sorted[Math.min(lowerIndex + 1, sorted.length - 1)];
  return lower + (upper - lower) * fraction;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
