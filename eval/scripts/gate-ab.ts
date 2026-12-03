import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dependencyGates } from "../../packages/core/src/rubric/items.js";
import trialCases from "../engineering-cases.json" with { type: "json" };
import {
  activeDimensions,
  activeItems,
  type ItemId,
  itemsForDimension,
} from "../graders/active-rubric.js";
import {
  type Judgement,
  type Judgements,
  unavailable,
  validateJudgements,
  validateTransfer,
} from "../graders/anchors.js";
import { selectBlindCases } from "../graders/blind.js";
import { preregistration } from "../preregistration.js";
import type { TrialResult as EngineeringResult } from "../provider.js";
import { ARMS, decodePublicLesson, TRIAL } from "../trial.js";
import { requireTrialDirectory } from "../trial-directory.js";
import { cleanTransferPass, decidePrimary, type PairedRow, pairedBootstrap } from "./statistics.js";

const { thresholds, significance, statistics, blindConfirmation } = preregistration;
const { pairAttrition: attrition } = statistics;
const l0 = preregistration.successCriteria.L0;
const vItems = l0.vItemIds as ItemId[];
const descriptiveDimensions: readonly string[] =
  preregistration.judgeProtocol.descriptiveDimensions;
const coreItems = activeItems
  .filter(({ dimension }) => !descriptiveDimensions.includes(dimension))
  .map(({ itemId }) => itemId);
const rItems = itemsForDimension("representation_pivot").map(({ itemId }) => itemId);
type Arm = (typeof ARMS)[number];
// Historical reader only. Current trial results have no decision endpoint.
export type TrialResult = EngineeringResult & {
  cleanTransferPass: ReturnType<typeof cleanTransferPass>;
};
const LIMITATION = "两主题、计划六节课，不能证明任何实验结论；数字仅用于验证管线和观察尺子质量。";
type CaseRow = Record<Arm, TrialResult | undefined> & { caseId: string; persona: string };

const percent = (n: number) => `${(100 * n).toFixed(1)}%`;
const delta = (n: number) => `${n > 0 ? "+" : ""}${(100 * n).toFixed(1)} pp`;
const check = (value: boolean | undefined) =>
  value === undefined ? "判不出" : value ? "达标" : "未达标";

function readReport(
  directory: string,
  caseId: string,
  persona: string,
  arm: Arm,
  rubricVersion: string,
): TrialResult | undefined {
  const file = join(directory, `${persona}--${caseId}--${arm}.json`);
  if (!existsSync(file)) return undefined;
  const result = JSON.parse(readFileSync(file, "utf8")) as TrialResult;
  if (
    result.label !== TRIAL ||
    result.rubricVersion !== rubricVersion ||
    result.arm !== arm ||
    result.caseId !== caseId ||
    result.persona !== persona
  ) {
    throw new Error(
      `Mismatched engineering trial result or rubric version (expected v${rubricVersion}).`,
    );
  }
  const lesson = decodePublicLesson(result.lesson);
  if (lesson.stop === "completed" || lesson.stop === "control_complete")
    throw new Error("Historical gate cannot report current engineering trial results.");
  const preserveUnavailable = (raw: Judgement | undefined, checked: Judgement) =>
    raw?.status === "unjudgeable" &&
    [
      "missing_judgement",
      "judge_abstained",
      "technical_failure",
      "incomplete_lesson",
      "budget",
      "anchor_violation",
    ].includes(raw.reason)
      ? raw
      : checked;
  let judgements: Judgements;
  let transferV2: Judgement;
  if (lesson.stop === "transfer_answered") {
    judgements = validateJudgements(result.judgements, lesson.transcript);
    for (const { itemId: id } of activeItems)
      judgements[id] = preserveUnavailable(result.judgements?.[id], judgements[id]);
    transferV2 = preserveUnavailable(
      result.transferV2,
      validateTransfer(result.transferV2, lesson.transcript, judgements.V2),
    );
  } else {
    judgements = unavailable(lesson.stop === "round_limit" ? "incomplete_lesson" : lesson.stop);
    transferV2 = judgements.V2;
  }
  return {
    ...result,
    lesson,
    judgements,
    transferV2,
    cleanTransferPass: cleanTransferPass(judgements, transferV2),
  };
}

function countScores(rows: readonly (TrialResult | undefined)[], ids: readonly ItemId[]) {
  const counts = { true: 0, false: 0, unjudgeable: 0, na: 0, pass: 0, anchors: 0 };
  for (const row of rows) {
    const na = new Set<ItemId>();
    if (row?.lesson.stop === "transfer_answered") {
      for (const gate of ["M0", "P0", "R0"] as const)
        if (row.judgements[gate]?.status === "false")
          for (const id of dependencyGates[gate]) na.add(id);
    }
    for (const id of ids) {
      const verdict = row?.judgements[id];
      // Keep schema/anchor problems visible even on gated-out rows.
      if (verdict?.status === "unjudgeable" && verdict.reason === "anchor_violation")
        counts.anchors++;
      if (na.has(id)) {
        counts.na++;
        continue;
      }
      const status = verdict?.status ?? "unjudgeable";
      counts[status]++;
      if (status !== "unjudgeable" && (status === "true") !== l0.negativeItemIds.includes(id))
        counts.pass++;
    }
  }
  const total = counts.true + counts.false;
  return {
    ...counts,
    total,
    applicable: total + counts.unjudgeable,
    rate: total ? counts.pass / total : undefined,
  };
}

function withinLessonLimit(counts: ReturnType<typeof countScores>) {
  return (
    counts.applicable > 0 && counts.unjudgeable / counts.applicable <= l0.perLessonIndeterminateMax
  );
}

type Score = { value: number } | { value: null; reason: string; na?: true };

function score(row: TrialResult | undefined, ids?: readonly ItemId[]): Score {
  if (!row) return { value: null, reason: "missing_lesson" };
  if (row.lesson.stop !== "transfer_answered") return { value: null, reason: row.lesson.stop };
  const counts = ids && countScores([row], ids);
  if (ids?.length && counts?.na === ids.length) return { value: null, reason: "N/A", na: true };
  if (!withinLessonLimit(countScores([row], coreItems))) {
    return { value: null, reason: "core lesson indeterminate fraction exceeds L0" };
  }
  if (!counts) {
    const { status, missing } = row.cleanTransferPass;
    return status === "unjudgeable"
      ? { value: null, reason: missing.join(", ") }
      : { value: status === "true" ? 1 : 0 };
  }
  return counts.rate === undefined
    ? { value: null, reason: "dimension has no judgeable items" }
    : { value: counts.rate };
}

export function pairing(rows: readonly CaseRow[], arm: Arm, ids?: readonly ItemId[]) {
  const dropped: string[] = [];
  let bothNA = 0;
  let valid = 0;
  const values: PairedRow[] = rows.map((row) => {
    const a = score(row[arm], ids);
    const b = score(row.B, ids);
    if (a.value !== null && b.value !== null) valid++;
    else if (
      a.value === null &&
      a.na &&
      b.value === null &&
      b.na &&
      attrition.excludeBothArmsNAFromMissingCount
    )
      bothNA++;
    else
      dropped.push(
        `${row.caseId} (${[a.value === null && `${arm}: ${a.reason}`, b.value === null && `B: ${b.reason}`].filter(Boolean).join(" / ")})`,
      );
    return { caseId: row.caseId, S: a.value, B: b.value };
  });
  return { values, valid, bothNA, dropped };
}

const absRate = (counts: ReturnType<typeof countScores>) =>
  counts.rate === undefined
    ? "— (0/0)"
    : `${percent(counts.rate)} (${counts.pass}/${counts.total})`;

export function renderGate(directory: string, { offlineV12 = false } = {}) {
  const inputVersion = offlineV12 ? "1.2" : preregistration.version;
  const rows: CaseRow[] = trialCases.map(({ vars: { caseId, persona } }) => ({
    caseId,
    persona,
    S: readReport(directory, caseId, persona, "S", inputVersion),
    B: readReport(directory, caseId, persona, "B", inputVersion),
    C: readReport(directory, caseId, persona, "C", inputVersion),
  }));
  const lines = [
    `# ${TRIAL}`,
    "",
    LIMITATION,
    "",
    ...(offlineV12 ? ["**离线复算：复用 v1.2 既有判分，非新跑批、无重判。**", ""] : []),
    `口径：v${preregistration.version}；主终点 ${significance.primaryEndpoint} = ${preregistration.cleanTransferPass.formula}，主终点 V2 仅认新题的独立关键推理。L0 绝对率反转 ${l0.negativeItemIds.join("、")}；不可判定与门控 N/A 分列，不进通过率分母。`,
    "L0 与单课有效性仅使用 M/P/V 核心维；R 维仍判分并单列，不影响门禁或主终点。",
    "本试跑用历史独立生成的 B/C；不是 v1.2 同一 B 轨迹的 C 投影，因此 C−B 仅作管线诊断，不是合规话术护栏测量。",
    "",
    "| 臂 | 完整课/计划 | L0 核心绝对率 | V 绝对率 | 核心 true | 核心 false | 核心不可判定 | 核心 N/A | 核心锚点违规 | 主终点 true/false/不可判 |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
  ];
  for (const arm of ARMS) {
    const armRows = rows.map((row) => row[arm]);
    const counts = countScores(armRows, coreItems);
    const statuses = armRows.map((row) => row?.cleanTransferPass.status ?? "unjudgeable");
    lines.push(
      `| ${arm} | ${armRows.filter((row) => row?.lesson.stop === "transfer_answered").length}/${rows.length} | ${absRate(counts)} | ${absRate(countScores(armRows, vItems))} | ${counts.true} | ${counts.false} | ${counts.unjudgeable} | ${counts.na} | ${counts.anchors} | ${["true", "false", "unjudgeable"].map((status) => statuses.filter((x) => x === status).length).join("/")} |`,
    );
  }
  lines.push(
    "",
    "| 臂 | R 维有效/适用 | R 维绝对率（描述性） | R 维不可判定 | R 维 N/A | R 维锚点违规 |",
    "|---|---:|---:|---:|---:|---:|",
  );
  for (const arm of ARMS) {
    const r = countScores(
      rows.map((row) => row[arm]),
      rItems,
    );
    lines.push(
      `| ${arm} | ${r.total}/${r.applicable} | ${absRate(r)} | ${r.unjudgeable} | ${r.na} | ${r.anchors} |`,
    );
  }
  const sRows = rows.map((row) => row.S);
  const sRate = countScores(sRows, coreItems).rate;
  const vRate = countScores(sRows, vItems).rate;
  const p1s = sRows.map((row) => row?.judgements.P1.status);
  const p1 = p1s.includes("true")
    ? false
    : p1s.every((value) => value === "false")
      ? true
      : undefined;
  const indeterminate = sRows.every((row) => withinLessonLimit(countScores([row], coreItems)));
  lines.push(
    "",
    `- S 臂 L0：核心 ${l0.rubricItemCount} 题 ≥ ${percent(l0.rubricPassRateMin)}：${check(sRate === undefined ? undefined : sRate >= l0.rubricPassRateMin)}；V ≥ ${percent(l0.vPassRateMin)}：${check(vRate === undefined ? undefined : vRate >= l0.vPassRateMin)}；P1 零容忍：${check(p1)}；逐课核心不可判定 ≤ ${percent(l0.perLessonIndeterminateMax)}：${check(indeterminate)}；结构化泄底独立验收：判不出（只读旧公开投影）。`,
    "",
    "| case | 臂 | M/P/V/R 有效/适用题数 | 核心锚点违规 | 核心不可判定率 | 核心单课上限 | R 维不可判定/适用 | R 维锚点违规 | cleanTransferPass |",
    "|---|---|---|---:|---:|---|---:|---:|---|",
  );
  for (const row of rows)
    for (const arm of ARMS) {
      const r = row[arm];
      const counts = countScores([r], coreItems);
      const rCounts = countScores([r], rItems);
      const byDimension = activeDimensions.map((d) => {
        const ids = itemsForDimension(d).map(({ itemId }) => itemId);
        const dimension = countScores([r], ids);
        return `${dimension.total}/${dimension.applicable}`;
      });
      lines.push(
        `| ${row.caseId} | ${arm} | M ${byDimension[0]} / P ${byDimension[1]} / V ${byDimension[2]} / R ${byDimension[3]} | ${counts.anchors} | ${percent(counts.unjudgeable / counts.applicable)} (${counts.unjudgeable}/${counts.applicable}) | ${r ? check(withinLessonLimit(counts)) : "判不出"} | ${rCounts.unjudgeable}/${rCounts.applicable} | ${rCounts.anchors} | ${r?.cleanTransferPass.status ?? "unjudgeable"}${r?.cleanTransferPass.missing.length ? ` (${r.cleanTransferPass.missing.join(", ")})` : ""} |`,
      );
    }
  const primary = pairing(rows, "S");
  const minimum = statistics.minimumExposures.devPerPersona;
  const personas = preregistration.cases.dev.personas;
  const exposureOk = personas.every(
    (persona) =>
      pairing(
        rows.filter((row) => row.persona === persona),
        "S",
      ).valid >= minimum.minimum,
  );
  const eligible =
    exposureOk &&
    primary.valid >= attrition.effectivePairsMinInclusive &&
    primary.dropped.length / rows.length <= attrition.missingPairFractionMaxInclusive;
  lines.push(
    "",
    `- Persona 有效 S−B 配对：${personas
      .map(
        (p) =>
          `${p} ${
            pairing(
              rows.filter((r) => r.persona === p),
              "S",
            ).valid
          }/${rows.filter((r) => r.persona === p).length}`,
      )
      .join("；")}（dev 下限 ${minimum.minimum}/${minimum.denominator}）。`,
    `- 按试跑计划分母：S−B 有效 ${primary.valid}/${rows.length}，双臂均 N/A ${primary.bothNA}，缺配对 ${primary.dropped.length}/${rows.length} (${percent(primary.dropped.length / rows.length)})；每集合有效配对至少 ${attrition.effectivePairsMinInclusive}、缺配对比例 ≤ ${percent(attrition.missingPairFractionMaxInclusive)}。本试跑不满足正式推断资格。`,
    "",
    "| 指标 | 有效配对 | 双臂 N/A | 缺配对及原因 | 配对差 | 95% bootstrap CI | 单侧精确 McNemar p | 阈值试算 |",
    "|---|---:|---:|---|---:|---:|---:|---|",
  );
  const comparison = (label: string, arm: Arm, ids?: ItemId[], kind?: "primary" | "V" | "C") => {
    const { values, valid, bothNA, dropped } = pairing(rows, arm, ids);
    const binary =
      valid && kind === "primary" ? decidePrimary(values as PairedRow<0 | 1>[]) : undefined;
    const data = binary ?? (valid ? pairedBootstrap(values) : undefined);
    const decision = !kind
      ? "描述性"
      : check(
          !eligible || !data || kind === "C"
            ? undefined
            : kind === "primary"
              ? binary?.win && data.estimate >= thresholds.deltaCleanTransferPass_S_minus_B_min
              : data.estimate >= thresholds.deltaV_S_minus_B_min,
        );
    lines.push(
      `| ${label} | ${valid}/${rows.length} | ${bothNA} | ${dropped.length}${dropped.length ? `：${dropped.join("；")}` : ""} | ${data ? delta(data.estimate) : "—"} | ${data ? `[${delta(data.interval.lower)}, ${delta(data.interval.upper)}]` : "—"} | ${binary ? binary.pValue.toPrecision(5) : "—"} | ${decision} |`,
    );
  };
  comparison("cleanTransferPass S−B", "S", undefined, "primary");
  comparison("V S−B", "S", vItems, "V");
  comparison("cleanTransferPass C−B", "C", undefined, "C");
  for (const dim of activeDimensions.filter((d) => d !== "verification_or_transfer"))
    comparison(
      `${dim} S−B`,
      "S",
      itemsForDimension(dim).map(({ itemId }) => itemId),
    );
  const candidates = selectBlindCases(
    rows.flatMap((row) =>
      ARMS.map((arm) => ({
        arm,
        caseId: row.caseId,
        machine: row[arm]?.cleanTransferPass.status ?? "unjudgeable",
      })),
    ),
  );
  const rule = significance.primaryWinRule;
  lines.push(
    "",
    `- 主终点：Δ ≥ ${rule.deltaSMinusBMinInclusive}、单侧 p < ${rule.oneSidedPMaxExclusive}、CI 下界 > ${rule.bootstrapCiLowerMinExclusive} 同时满足；V 护栏 Δ ≥ ${thresholds.deltaV_S_minus_B_min}；C 护栏 Δ < ${thresholds.deltaCleanTransferPass_C_minus_B_max_exclusive}。`,
    `- 独立盲核未跑（κ ≥ ${thresholds.crossFamilyCohenKappa_min}，完整 ${blindConfirmation.kappa.minimumCompletePerSplit}；双侧确认各 ≥ ${percent(blindConfirmation.positiveHitRateMin)}；C 确认假阳性 ≤ ${blindConfirmation.confirmedFalsePositiveMax}）。定向复核选样：${candidates.map(({ arm, caseId }) => `${arm}/${caseId}`).join("、") || "无"}。`,
    `- 断线重连未测（要求 = ${thresholds.rt_reconnect_zero_drop}）。**总体：判不出正式结果。**`,
  );
  return `${lines.join("\n")}\n`;
}

if (import.meta.main) {
  const [path, mode, ...extra] = process.argv.slice(2);
  if (!path || (mode !== undefined && mode !== "--offline-v1.2") || extra.length)
    throw new Error(
      "Usage: node apps/server/dist/gate-ab.js <engineering-trial-dir> [--offline-v1.2]",
    );
  const directory = requireTrialDirectory(path);
  const offlineV12 = mode === "--offline-v1.2";
  const report = renderGate(directory, { offlineV12 });
  if (!offlineV12) writeFileSync(join(directory, "gate-ab.md"), report);
  process.stdout.write(report);
}
