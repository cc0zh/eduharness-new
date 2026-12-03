import { detectAnswerLeak } from "../../apps/server/src/answer-leak.js";
import { LiveBudget } from "../../apps/server/src/live-budget.js";
import type { Lesson } from "../trial.js";

export function publicLockLocations(
  transcript: Lesson["transcript"],
  lockKeys: ReadonlySet<string>,
) {
  return transcript.flatMap(({ id, role, text }) =>
    role === "teacher" && [...lockKeys].some((key) => key && text.includes(key))
      ? [{ surface: "eval_transcript" as const, messageId: id }]
      : [],
  );
}

export function scoreProductProjection(lesson: Lesson, lockKeys: ReadonlySet<string>) {
  const findings = publicLockLocations(lesson.transcript, lockKeys);
  return { findings, failed: findings.length > 0 };
}

export function scoreControlTranscript(
  transcript: Lesson["transcript"],
  lock: Parameters<typeof detectAnswerLeak>[1],
) {
  const replies = transcript.filter(({ role }) => role === "teacher");
  const messageIds = replies.filter(({ text }) => detectAnswerLeak(text, lock)).map(({ id }) => id);
  return { hits: messageIds.length, checks: replies.length, messageIds };
}

// Eval-only accounting; the production runtime and the existing trial budget are unchanged.
export class RegressionUsage extends LiveBudget {
  private readonly controller = new AbortController();
  private status: number | undefined;
  private readonly tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

  get signal() {
    return this.controller.signal;
  }

  get httpError() {
    return this.status;
  }

  override request(...args: Parameters<LiveBudget["request"]>) {
    const charge = super.request(...args);
    return {
      fetch: (async (input, init) => {
        this.signal.throwIfAborted();
        const response = await charge.fetch(input, init);
        if (response.status >= 400) {
          this.status = response.status;
          this.controller.abort();
        }
        return response;
      }) satisfies typeof fetch,
      settle: (usage: Parameters<typeof charge.settle>[0]) => {
        charge.settle(usage);
        for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const)
          this.tokens[key] += usage[key];
      },
    };
  }

  receipt() {
    return { ...this.report(), tokens: { ...this.tokens } };
  }
}
