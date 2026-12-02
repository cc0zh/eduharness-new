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
  lesson: Lesson;
  judgeModel: string;
  judgements: Judgements;
};

function runtime() {
  const directory = process.env.EDUHARNESS_TRIAL_DIR;
  if (!directory)
    throw new Error("Use pnpm eval:trial to start an isolated, budgeted engineering trial.");
  const apiKey = loadDeepSeekKey();
  const judgeKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey || !judgeKey)
    throw new Error("Configure DeepSeek and OpenRouter credentials for the trial.");
  const teacher = deepSeek();
  const regrade = process.env.EDUHARNESS_REUSE_LESSONS;
  const source = regrade ? requireTrialDirectory(regrade) : undefined;
  const budgetFile = join(source ?? requireTrialDirectory(directory), "trial-budget.json");
  return {
    directory: requireTrialDirectory(directory),
    source,
    apiKey,
    teacher,
    judge: createJudge(judgeKey),
    credentials: [apiKey, judgeKey],
    cases: new Set<string>(),
    budget: new LiveBudget(
      teacher.model,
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
      lesson = await runLesson(input, teacher, apiKey, budget, secrets, options?.abortSignal);
    }
    let judgements =
      lesson.stop === "transfer_answered"
        ? await judge(lesson.transcript, budget, options?.abortSignal)
        : unavailable(lesson.stop === "round_limit" ? "incomplete_lesson" : lesson.stop);
    try {
      assertPublic({ lesson, judgements }, secrets);
    } catch {
      lesson = { stop: "technical_failure", rounds: lesson.rounds, transcript: [] };
      judgements = unavailable("technical_failure");
    }
    const result: TrialResult = {
      label: TRIAL,
      arm,
      caseId,
      persona,
      lesson,
      judgeModel: JUDGE_MODEL,
      judgements,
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
      `Judge: ${JUDGE_MODEL}`,
      ...lesson.transcript.map(
        (message) => `## ${citationId(message)} ${message.role}\n\n${message.text}`,
      ),
      "## Rubric",
      ...Object.entries(judgements).map(([id, result]) =>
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
