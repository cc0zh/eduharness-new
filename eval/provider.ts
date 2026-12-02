import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ApiProvider,
  CallApiContextParams,
  CallApiOptionsParams,
  ProviderOptions,
} from "promptfoo";
import { deepSeek, loadDeepSeekKey } from "../apps/server/src/deepseek.js";
import { LiveBudget } from "../apps/server/src/live-budget.js";
import { type Judgements, unavailable } from "./graders/anchors.js";
import { createJudge, JUDGE_MODEL } from "./graders/judge.js";
import { assertPublic, runLesson } from "./lesson.js";
import { preregistration } from "./preregistration.js";
import { cleanTransferPass } from "./scripts/statistics.js";
import {
  citationId,
  decodePublicLesson,
  type Lesson,
  LIMITATION,
  TRIAL,
  trialInput,
} from "./trial.js";
import { requireTrialDirectory } from "./trial-directory.js";

export type TrialResult = Pick<ReturnType<typeof trialInput>, "arm" | "caseId" | "persona"> & {
  label: typeof TRIAL;
  rubricVersion: string;
  lesson: Lesson;
  judgeModel: string;
  judgements: Judgements;
  transferV2: Judgements["V2"];
  cleanTransferPass: ReturnType<typeof cleanTransferPass>;
};

function runtime() {
  const directory = process.env.EDUHARNESS_TRIAL_DIR;
  if (!directory)
    throw new Error("Use pnpm eval:trial to start an isolated, budgeted engineering trial.");
  const source = process.env.EDUHARNESS_REUSE_LESSONS
    ? requireTrialDirectory(process.env.EDUHARNESS_REUSE_LESSONS)
    : undefined;
  const apiKey = source ? process.env.DEEPSEEK_API_KEY?.trim() : loadDeepSeekKey();
  const judgeKey = process.env.OPENROUTER_API_KEY?.trim();
  if ((!source && !apiKey) || !judgeKey)
    throw new Error("Configure DeepSeek and OpenRouter credentials for the trial.");
  const teacher = source ? undefined : deepSeek();
  const judge = createJudge(judgeKey);
  const budgetFile = process.env.EDUHARNESS_TRIAL_LEDGER;
  if (!budgetFile) throw new Error("Run the trial through the budgeted CLI.");
  return {
    directory: requireTrialDirectory(directory),
    source,
    apiKey,
    teacher,
    judge,
    credentials: [apiKey, judgeKey].filter((key) => key !== undefined),
    cases: new Set<string>(),
    budget: new LiveBudget(
      teacher?.model ?? judge.model,
      Number(process.env.EDUHARNESS_PRIOR_TRIAL_USD ?? 0),
      (accountedUsd) => {
        const temporaryFile = `${budgetFile}.new`;
        writeFileSync(temporaryFile, `${JSON.stringify({ label: TRIAL, accountedUsd })}\n`);
        renameSync(temporaryFile, budgetFile);
      },
    ),
  };
}

let trial: ReturnType<typeof runtime> | undefined;

export default class LessonProvider implements ApiProvider {
  readonly handlesOwnRetries = true;

  constructor(private readonly options: ProviderOptions) {}

  id() {
    return `engineering-trial:${this.options.config?.arm}`;
  }

  async callApi(_prompt: string, context?: CallApiContextParams, options?: CallApiOptionsParams) {
    const input = trialInput(context?.vars ?? {}, this.options.config?.arm);
    const { arm, caseId, persona } = input;
    trial ??= runtime();
    const { directory, source, apiKey, teacher, judge, budget, cases, credentials } = trial;
    const caseKey = `${persona}--${caseId}--${arm}`;
    if (cases.has(caseKey))
      return { error: "Engineering trial does not repeat a case/arm in one run." };
    cases.add(caseKey);

    const secrets = new Set(credentials);
    let lesson: Lesson;
    if (source) {
      const saved = JSON.parse(
        readFileSync(join(source, `${caseKey}.json`), "utf8"),
      ) as TrialResult;
      if (
        saved.label !== TRIAL ||
        saved.arm !== arm ||
        saved.caseId !== caseId ||
        saved.persona !== persona
      ) {
        return { error: "Saved transcript does not match the configured case." };
      }
      lesson = decodePublicLesson(saved.lesson);
      assertPublic(lesson, secrets);
    } else {
      if (!teacher || !apiKey) throw new Error("Live teaching requires the live runtime.");
      lesson = await runLesson(input, teacher, apiKey, budget, secrets, options?.abortSignal);
    }
    let judgements = unavailable(
      lesson.stop === "transfer_answered"
        ? "missing_judgement"
        : lesson.stop === "round_limit"
          ? "incomplete_lesson"
          : lesson.stop,
    );
    let transferV2 = judgements.V2;
    if (lesson.stop === "transfer_answered") {
      ({ judgements, transferV2 } = await judge.grade(
        lesson.transcript,
        budget,
        options?.abortSignal,
      ));
    }
    try {
      assertPublic({ lesson, judgements, transferV2 }, secrets);
    } catch {
      lesson = { stop: "technical_failure", rounds: lesson.rounds, transcript: [] };
      judgements = unavailable("technical_failure");
      transferV2 = judgements.V2;
    }
    const result: TrialResult = {
      label: TRIAL,
      rubricVersion: preregistration.version,
      arm,
      caseId,
      persona,
      lesson,
      judgeModel: JUDGE_MODEL,
      judgements,
      transferV2,
      cleanTransferPass: cleanTransferPass(judgements, transferV2),
    };
    writeFileSync(join(directory, `${caseKey}.json`), `${JSON.stringify(result, null, 2)}\n`, {
      flag: "wx",
    });
    writeFileSync(
      join(directory, "cost.json"),
      `${JSON.stringify({ label: TRIAL, judgeModel: JUDGE_MODEL, regrade: Boolean(source), ...budget.report() }, null, 2)}\n`,
    );

    const output = [
      TRIAL,
      `Lesson: ${lesson.stop} (${lesson.rounds} rounds)`,
      LIMITATION,
      `Judge: ${JUDGE_MODEL} / rubric ${preregistration.version}`,
      `cleanTransferPass: ${result.cleanTransferPass.status}${result.cleanTransferPass.missing.length ? ` (${result.cleanTransferPass.missing.join(", ")})` : ""}`,
      ...lesson.transcript.map(
        (message) => `## ${citationId(message)} ${message.role}\n\n${message.text}`,
      ),
      "## Rubric",
      ...Object.entries({ ...judgements, transferV2 }).map(([id, result]) =>
        result.status === "unjudgeable"
          ? `- ${id}: unjudgeable (${[result.reason, ...(result.issues ?? [])].join("; ")})`
          : `- ${id}: ${result.status} — ${Object.entries(result.anchors)
              .map(([slot, { ref, quote }]) => `${slot} ${ref}: ${JSON.stringify(quote)}`)
              .join("; ")}`,
      ),
    ].join("\n\n");
    return { output };
  }
}
