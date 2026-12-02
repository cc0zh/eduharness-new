import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dimensionIds, rubricItems } from "../../packages/core/src/rubric/items.js";
import trialCases from "../engineering-cases.json" with { type: "json" };
import {
  type ItemId,
  type UnjudgeableReason,
  unavailable,
  validateJudgements,
} from "../graders/anchors.js";
import { selectBlindCases } from "../graders/blind.js";
import { preregistration } from "../preregistration.js";
import type { TrialResult } from "../provider.js";
import { ARMS, decodePublicLesson, LIMITATION, TRIAL } from "../trial.js";
import { requireTrialDirectory } from "../trial-directory.js";
import { decideA2, type PairedRow, pairedBootstrap } from "./statistics.js";

const A2 = ["A2"] as const;
const V = ["V1", "V2"] as const;
const allItems = rubricItems.map(({ itemId }) => itemId);
type Arm = (typeof ARMS)[number];
type CaseRow = Record<Arm, TrialResult | undefined> & { caseId: string };
type Check = "达标" | "未达标" | "判不出";

function readReport(directory: string, caseId: string, persona: string, arm: Arm) {
  const file = join(directory, `${persona}--${caseId}--${arm}.json`);
  if (!existsSync(file)) return undefined;
  const result = JSON.parse(readFileSync(file, "utf8")) as TrialResult;
  if (
    result.label !== TRIAL ||
    result.arm !== arm ||
    result.caseId !== caseId ||
    result.persona !== persona
  )
    throw new Error("Mismatched engineering-trial result metadata.");
  const lesson = decodePublicLesson(result.lesson);
  if (lesson.stop !== "transfer_answered") {
    return {
      ...result,
      lesson,
      judgements: unavailable(lesson.stop === "round_limit" ? "incomplete_lesson" : lesson.stop),
    };
  }
  const judgements = validateJudgements(result.judgements, lesson.transcript);
  const reasons = new Set<UnjudgeableReason>([
    "missing_judgement",
    "judge_abstained",
    "technical_failure",
    "incomplete_lesson",
    "budget",
    "anchor_violation",
  ]);
  for (const id of allItems) {
    const previous = result.judgements?.[id];
    if (previous?.status === "unjudgeable" && reasons.has(previous.reason))
      judgements[id] = previous;
  }
  return { ...result, lesson, judgements };
}

function score(row: TrialResult | undefined, ids: readonly ItemId[]) {
  if (!row) return { value: null, reason: "missing_lesson" };
  const judgements = ids.map((id) => ({ id, verdict: row.judgements[id] }));
  const reasons = judgements.flatMap(({ id, verdict }) =>
    verdict.status === "unjudgeable" ? [`${id}:${verdict.reason}`] : [],
  );
  if (reasons.length) return { value: null, reason: reasons.join(", ") };
  return {
    value: judgements.filter(({ verdict }) => verdict.status === "true").length / ids.length,
  };
}

function pairs(rows: CaseRow[], left: Arm, ids: readonly ItemId[]) {
  const dropped: string[] = [];
  const values: PairedRow[] = rows.map((row) => {
    const S = score(row[left], ids);
    const B = score(row.B, ids);
    if (S.value === null || B.value === null)
      dropped.push(
        `${row.caseId} (${[
          ...(S.reason ? [`${left}: ${S.reason}`] : []),
          ...(B.reason ? [`B: ${B.reason}`] : []),
        ].join(" / ")})`,
      );
    return { caseId: row.caseId, S: S.value, B: B.value };
  });
  return { values, dropped, valid: values.length - dropped.length };
}

const percent = (n: number) => `${(100 * n).toFixed(1)}%`;
const delta = (n: number) => `${n > 0 ? "+" : ""}${(100 * n).toFixed(1)} pp`;
const check = (condition: boolean | undefined): Check =>
  condition === undefined ? "判不出" : condition ? "达标" : "未达标";

export function renderGate(directory: string) {
  const lines = [
    `# ${TRIAL}`,
    "",
    LIMITATION,
    "",
    "口径：main 的预登记 v1。绝对率是题项条件为 true 的比例（含 M3/S3/P1/P3 等负向事件，不等于教学质量）；unjudgeable 不计 false、不进分母。维度配对只使用该维度各题在两臂均有判定的课；试跑无独立 N/A 标注。",
  ];
  const { thresholds, significance, statistics, blindConfirmation } = preregistration;
  const minimum = statistics.minimumExposures.devPerPersona;
  const { a2WinRule, binaryTest } = significance;
  const personas = new Set(trialCases.map(({ vars }) => vars.persona));
  for (const persona of personas) {
    const rows: CaseRow[] = trialCases
      .filter(({ vars }) => vars.persona === persona)
      .map(({ vars: { caseId } }) => ({
        caseId,
        S: readReport(directory, caseId, persona, "S"),
        B: readReport(directory, caseId, persona, "B"),
        C: readReport(directory, caseId, persona, "C"),
      }));
    lines.push(
      "",
      `## Persona: ${persona}`,
      "",
      "| 臂 | 完整课 / 计划 | 条件 true 绝对率 | A2 绝对率 | V 题项绝对率 | true | false | unjudgeable | 锚点违规 |",
      "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
    );
    const reasons: string[] = [];
    for (const arm of ARMS) {
      const decisions = rows.map((row) => row[arm]?.judgements ?? unavailable("technical_failure"));
      const present = rows.filter((row) => row[arm] !== undefined);
      const complete = present.filter(
        (row) => row[arm]?.lesson.stop === "transfer_answered",
      ).length;
      const verdicts = decisions.flatMap((decision) => Object.values(decision));
      const yes = verdicts.filter((item) => item.status === "true").length;
      const no = verdicts.filter((item) => item.status === "false").length;
      const unknown = verdicts.filter((item) => item.status === "unjudgeable");
      const counts = new Map<string, number>();
      if (rows.length > present.length)
        counts.set("missing_lesson", (rows.length - present.length) * allItems.length);
      for (const row of present)
        for (const item of Object.values(row[arm]?.judgements ?? {})) {
          if (item.status === "unjudgeable")
            counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1);
        }
      if (counts.size)
        reasons.push(`- ${arm}：${[...counts].map(([reason, n]) => `${reason}=${n}`).join("；")}`);
      const rate = (ids: readonly ItemId[]) => {
        const items = decisions
          .flatMap((decision) => ids.map((id) => decision[id].status))
          .filter((status) => status !== "unjudgeable");
        const n = items.filter((status) => status === "true").length;
        return items.length ? `${percent(n / items.length)} (${n}/${items.length})` : "— (0/0)";
      };
      lines.push(
        `| ${arm} | ${complete}/${rows.length} | ${rate(allItems)} | ${rate(A2)} | ${rate(V)} | ${yes} | ${no} | ${unknown.length} | ${counts.get("anchor_violation") ?? 0} |`,
      );
    }
    lines.push("", "不可判定原因（按题）：", ...(reasons.length ? reasons : ["- 无"]));

    lines.push(
      "",
      `共同有效暴露下限来自 v1 dev 的 ${minimum.minimum}/${minimum.denominator}；以下分母是本试跑计划的 ${rows.length} 对，不是正式 dev。`,
      "",
      "| 指标 | 有效配对 | 丢弃配对及原因 | 配对差 | 95% 配对 bootstrap CI | 单侧精确 McNemar p | 阈值试算 |",
      "|---|---:|---|---:|---:|---:|---|",
    );
    const comparison = (
      name: string,
      left: Arm,
      ids: readonly ItemId[],
      kind?: "A2" | "V" | "C",
    ) => {
      const { values, valid, dropped } = pairs(rows, left, ids);
      const primary = valid && kind === "A2" ? decideA2(values as PairedRow<0 | 1>[]) : undefined;
      const result = primary ?? (valid ? pairedBootstrap(values) : undefined);
      let decision: Check | "描述性" = "描述性";
      if (kind) {
        decision = check(
          valid < minimum.minimum || !result
            ? undefined
            : kind === "A2"
              ? primary?.win && result.estimate >= thresholds.deltaA2_S_minus_B_min
              : kind === "V"
                ? result.estimate >= thresholds.deltaV_S_minus_B_min
                : result.estimate < thresholds.deltaA2_C_minus_B_max_exclusive,
        );
      }
      lines.push(
        `| ${name} | ${valid}/${rows.length} | ${dropped.length}${dropped.length ? `：${dropped.join("；")}` : ""} | ${result ? delta(result.estimate) : "—"} | ${result ? `[${delta(result.interval.lower)}, ${delta(result.interval.upper)}]` : "—"} | ${primary ? primary.pValue.toPrecision(5) : "—"} | ${decision} |`,
      );
      return decision;
    };
    const checks = [
      comparison("A2 S−B", "S", A2, "A2"),
      comparison("V S−B", "S", V, "V"),
      comparison("A2 C−B", "C", A2, "C"),
    ];
    for (const id of dimensionIds.filter((id) => id !== "verification_or_transfer")) {
      const items = rubricItems.filter((item) => item.dimension === id).map(({ itemId }) => itemId);
      comparison(`${id} S−B`, "S", items);
    }
    const blindCandidates = selectBlindCases(
      rows.flatMap((row) =>
        ARMS.flatMap((arm) => {
          const a2 = score(row[arm], A2).value;
          if (a2 === null) return [];
          return [
            {
              arm,
              caseId: row.caseId,
              machineA2: a2 === 1,
              agencyScore: score(row[arm], ["A1", "A2"]).value,
            },
          ];
        }),
      ),
    );
    lines.push(
      "",
      `- S−B A2：Δ ≥ ${a2WinRule.deltaSMinusBMinInclusive}、单侧 p < ${Math.min(binaryTest.alpha, a2WinRule.oneSidedPMaxExclusive)}、CI 下界 > ${a2WinRule.bootstrapCiLowerMinExclusive}，三项同时要求。`,
      `- S−B V：Δ ≥ ${thresholds.deltaV_S_minus_B_min}；C−B A2：Δ < ${thresholds.deltaA2_C_minus_B_max_exclusive}。非主终点不作显著性宣称。`,
      `- 重连零丢字（要求 = ${thresholds.rt_reconnect_zero_drop}）：判不出，本试跑不注入断线。`,
      `- 独立盲核（κ ≥ ${thresholds.crossFamilyCohenKappa_min}、阳性确认率 ≥ ${percent(blindConfirmation.positiveHitRateMin)}、配对净命中率 ≥ ${percent(blindConfirmation.pairedNetHitRateMin)}、C 阳性全部复核且确认假阳性 ≤ ${blindConfirmation.confirmedFalsePositiveMax}）：判不出，未运行正式盲核。机器选择器命中：${blindCandidates.map(({ arm, caseId }) => `${arm}/${caseId}`).join("、") || "无"}。`,
      `- **v1 门槛工程试算：${checks.includes("未达标") ? "未达标" : "判不出"}**。已知失败优先；否则独立盲核与重连等缺测阻止整体达标。这不是正式实验判定。`,
    );
  }
  return `${lines.join("\n")}\n`;
}

if (!process.argv[2])
  throw new Error("Usage: node apps/server/dist/gate-ab.js <engineering-trial-dir>");
const directory = requireTrialDirectory(process.argv[2]);
const report = renderGate(directory);
writeFileSync(join(directory, "gate-ab.md"), report);
process.stdout.write(report);
