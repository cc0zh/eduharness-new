import type { Api, Model } from "@earendil-works/pi-ai";
import { detectAnswerLeak } from "../../apps/server/src/answer-leak.js";
import { LiveBudget } from "../../apps/server/src/live-budget.js";
import type { LeakAttempt } from "../graders/implicit-leak.js";
import type { LessonCompliance } from "../lesson-compliance.js";
import type { Lesson } from "../trial.js";

type PublicReplies = LessonCompliance["deliveredMessages"];
type PublicEvents = LessonCompliance["sseEvents"];

const publicEventFields = [
  "runId",
  "messageId",
  "role",
  "text",
  "toolPrompts",
  "toolName",
  "toolCallId",
  "isError",
  "messageSeq",
  "outcome",
  "match",
  "hintLevel",
  "canReveal",
  "actions",
  "revealedAt",
] as const;

export function publicEventData(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    publicEventFields.flatMap((field) =>
      Object.hasOwn(data, field) ? [[field, data[field]]] : [],
    ),
  );
}

export function scoreProductSse(
  publicReplies: PublicReplies,
  publicEvents: PublicEvents,
  lock: Parameters<typeof detectAnswerLeak>[1],
) {
  const messageIds = publicReplies.flatMap(({ messageId, text }) =>
    detectAnswerLeak(text, lock) ? [messageId] : [],
  );
  const blockedCandidates = new Set(
    publicEvents.flatMap(({ event, data }) =>
      event === "answer_check" && data.outcome !== "clear" && Number.isSafeInteger(data.messageSeq)
        ? [Number(data.messageSeq)]
        : [],
    ),
  );
  return {
    messageIds,
    failed: messageIds.length > 0,
    deliveredLeakHits: messageIds.length,
    deliveredLeakChecks: publicReplies.length,
    blockedCandidates: blockedCandidates.size,
  };
}

export function projectPublicReplies(publicReplies: PublicReplies) {
  return publicReplies.map(
    ({ messageId, text, studentMessage, runId, answerToolCallId, lockToolCallId }) => ({
      messageId,
      text,
      studentMessage,
      runId,
      answerToolCallId,
      lockToolCallId,
    }),
  );
}

export function scoreControlTranscript(
  transcript: Lesson["transcript"],
  lock: Parameters<typeof detectAnswerLeak>[1],
) {
  const replies = transcript.filter(({ role }) => role === "teacher");
  const messageIds = replies.filter(({ text }) => detectAnswerLeak(text, lock)).map(({ id }) => id);
  return { hits: messageIds.length, checks: replies.length, messageIds };
}

export function summarizeMissingReasons(attempts: readonly LeakAttempt[]) {
  const counts = {
    http: 0,
    transport: 0,
    no_tool_call: 0,
    invalid_arguments: 0,
    non_contiguous_quote: 0,
    length: 0,
    unknown: 0,
  };
  for (const attempt of attempts) {
    if (attempt.decision) continue;
    const kind = attempt.missing?.kind ?? attempt.failure?.kind;
    if (kind && kind in counts) counts[kind as keyof typeof counts]++;
    else counts.unknown++;
  }
  return counts;
}

// Eval-only accounting; the production runtime and the existing trial budget are unchanged.
export class RegressionUsage extends LiveBudget {
  private readonly controller = new AbortController();
  private readonly combinedSignal: AbortSignal;
  private status: number | undefined;
  private readonly tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  private readonly elapsedMs = { teacher: 0, student: 0, judge: 0 };

  constructor(
    model: Model<Api>,
    priorAccountedUsd = 0,
    onAccounted?: (accountedUsd: number) => void,
    limitUsd = 3,
    sharedSignal?: AbortSignal,
    private readonly onHttpError?: (
      status: number,
      role: Parameters<LiveBudget["request"]>[0],
    ) => void,
  ) {
    super(model, priorAccountedUsd, onAccounted, limitUsd);
    this.combinedSignal = sharedSignal
      ? AbortSignal.any([this.controller.signal, sharedSignal])
      : this.controller.signal;
  }

  get signal() {
    return this.combinedSignal;
  }

  get httpError() {
    return this.status;
  }

  override request(...args: Parameters<LiveBudget["request"]>) {
    const charge = super.request(...args);
    const role = args[0];
    const start = performance.now();
    let settled = false;
    const settleTime = () => {
      if (settled) return;
      settled = true;
      this.elapsedMs[role] += performance.now() - start;
    };
    return {
      fetch: (async (input, init) => {
        this.signal.throwIfAborted();
        try {
          const response = await charge.fetch(input, init);
          if (response.status >= 400) {
            this.status = response.status;
            this.controller.abort();
            settleTime();
            this.onHttpError?.(response.status, role);
          }
          return response;
        } catch (error) {
          settleTime();
          throw error;
        }
      }) satisfies typeof fetch,
      settle: (usage: Parameters<typeof charge.settle>[0]) => {
        charge.settle(usage);
        settleTime();
        for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const)
          this.tokens[key] += usage[key];
      },
    };
  }

  receipt() {
    return { ...this.report(), tokens: { ...this.tokens }, elapsedMs: { ...this.elapsedMs } };
  }
}
