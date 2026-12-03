import { randomUUID } from "node:crypto";
import type { Agent, AgentEvent } from "@earendil-works/pi-agent-core";
import {
  applyCheckTransition,
  isHelpRequest,
  type NativeMessage,
  type PersistedMessage,
  requestHint,
} from "../../../packages/core/src/index.js";
import { createRunAgent, type ServerRuntime } from "./agent-runtime.js";
import {
  type AnswerLock,
  type Assistant,
  detectAnswerLeak,
  draftedLocks,
  publicCandidate,
} from "./answer-leak.js";
import { observeRequests } from "./request-ledger.js";
import {
  assistantText,
  type PendingQuestion,
  type RunEvent,
  type SessionStore,
  type StoredSession,
} from "./session-store.js";

export type Turn =
  | { kind: "message"; text: string }
  | { kind: "help"; toolCallId: string }
  | {
      kind: "tool_answer";
      toolCallId: string;
      answer: string;
      thinking: string;
      confidence: number;
    };

type Slot = { messageId: string; seq: number; message: Assistant };

class ActiveRun {
  readonly id = randomUUID();
  agent?: Agent;
  abortRequested = false;
  runningTool?: { toolCallId: string; toolName: string };
  slot?: Slot;
  bufferDrafts = true;
  readonly writes: (() => void)[] = [];

  constructor(
    readonly session: StoredSession,
    private seq: number,
    readonly locks: readonly AnswerLock[],
    readonly hintOnly: boolean,
  ) {}

  nextSeq = () => ++this.seq;

  snapshot() {
    // Evaluate the entire candidate before exposing even the first fragment.
    if (!this.slot || this.bufferDrafts || this.locks.length) return;
    return {
      runId: this.id,
      messageId: this.slot.messageId,
      text: assistantText(this.slot.message),
    };
  }
}

export class Runs {
  private readonly active = new Map<string, ActiveRun>();
  private readonly subscribers = new Map<string, Set<() => void>>();

  constructor(
    readonly store: SessionStore,
    private readonly runtime?: ServerRuntime,
  ) {}

  accept(sessionId: string, turn: Turn | undefined) {
    // All writes are synchronous SQLite transactions. There is no await between the
    // liveness check, admission commit, and publication of the new run lock.
    const existing = this.active.get(sessionId);
    if (existing) return { code: 409 as const, body: this.activeStatus(existing) };
    if (!turn) return { code: 400 as const, body: { error: "invalid_turn" } };
    const session = this.store.session(sessionId);
    if (!session) return { code: 404 as const, body: { error: "session_not_found" } };
    if (session.status === "completed")
      return { code: 409 as const, body: { error: "session_completed" } };
    if (!this.runtime) return { code: 503 as const, body: { error: "runtime_not_configured" } };

    const { lesson, pendingToolCallId } = session;
    const available =
      pendingToolCallId ?? (lesson.retryCheck ? lesson.hint?.toolCallId : undefined);
    const help =
      turn.kind === "help" ||
      (available && isHelpRequest(turn.kind === "message" ? turn.text : turn.answer));
    const question = pendingToolCallId ? lesson.suspended : lesson.retryCheck;
    if (
      turn.kind === "message"
        ? !!pendingToolCallId && !help
        : turn.toolCallId !== available || !question
    ) {
      return {
        code: 409 as const,
        body: { error: "pending_answer_mismatch", pendingToolCallId: session.pendingToolCallId },
      };
    }

    const lock = this.store.commitment(sessionId, lesson.hint?.toolCallId);
    if (help && (!question || !available || !lesson.hint || lock?.toolCallId !== available))
      return { code: 409 as const, body: { error: "no_pending_question" } };
    const revealed = new Set(this.store.reveals(sessionId).map(({ toolCallId }) => toolCallId));
    const locks = [
      lock,
      ...[...revealed]
        .filter((id) => id !== lock?.toolCallId)
        .map((id) => this.store.commitment(sessionId, id)),
    ].flatMap((row) =>
      row
        ? [
            {
              toolCallId: row.toolCallId,
              answer: Buffer.from(row.bytes).toString("utf8"),
              points: JSON.parse(row.pointsJson),
              revealed: revealed.has(row.toolCallId),
            },
          ]
        : [],
    );
    const run = new ActiveRun(session, this.store.lastSeq(sessionId), locks, !!help);
    const acceptedSeq = this.store.write(() => {
      const now = Date.now();
      session.status = "active";
      session.round += 1;
      if (help && question && available && lesson.hint) {
        const hint = requestHint(lesson.hint);
        session.lesson = { ...lesson, hint, suspended: question, retryCheck: undefined };
        session.pendingToolCallId = available;
      }
      if (!help && turn.kind === "tool_answer" && question) {
        // Only the first answer consumes the provider's outstanding tool call.
        // Later attempts use the same question ID but are ordinary native user messages.
        if (!lesson.hint?.wrongAttempts) {
          this.store.insertMessage(
            this.record(run, {
              role: "toolResult",
              toolCallId: turn.toolCallId,
              toolName: question.kind,
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    answer: turn.answer,
                    thinking: turn.thinking,
                    confidence: turn.confidence,
                  }),
                },
              ],
              isError: false,
              timestamp: now,
            }),
            run.id,
          );
        }
        session.lesson = applyCheckTransition(
          { ...lesson, suspended: question, retryCheck: undefined },
          {
            type: "answer",
            answer: turn.answer,
          },
        );
        session.pendingToolCallId = null;
      }
      const record = this.record(run, {
        role: "user",
        content:
          turn.kind === "message" ? turn.text : turn.kind === "help" ? "请求提示" : turn.answer,
        timestamp: now,
        ...(!help && turn.kind === "tool_answer"
          ? { thought: turn.thinking, confidence: turn.confidence }
          : {}),
      });
      this.store.insertMessage(record, run.id);
      this.store.save(session);
      this.store.insertEvent(sessionId, run.id, run.nextSeq(), { type: "run_start" });
      const nextHint = session.lesson.hint;
      if (help && nextHint && nextHint.level !== lesson.hint?.level) {
        this.store.insertEvent(sessionId, run.id, run.nextSeq(), {
          type: "hint_advanced",
          toolCallId: nextHint.toolCallId,
          hintLevel: nextHint.level,
          reason: "help",
        });
      }
      return record.seq;
    });
    this.active.set(sessionId, run);
    this.notify(sessionId);
    const runtime = this.runtime;
    setImmediate(() => {
      void this.execute(run, runtime).catch(() => console.error("Unable to persist run", run.id));
    });
    return { code: 202 as const, body: { runId: run.id, acceptedSeq } };
  }

  abort(sessionId: string) {
    const run = this.active.get(sessionId);
    if (!run) return undefined;
    if (!run.abortRequested) {
      this.queueEvent(run, {
        type: "run_abort_requested",
        injected: this.runtime?.abortExperiment === true,
      });
    }
    run.abortRequested = true;
    run.agent?.abort();
    return this.activeStatus(run);
  }

  activeId(sessionId: string) {
    return this.active.get(sessionId)?.id;
  }

  snapshot(sessionId: string) {
    return this.active.get(sessionId)?.snapshot();
  }

  runningTool(sessionId: string) {
    const run = this.active.get(sessionId);
    if (run?.runningTool) return { runId: run.id, ...run.runningTool };
  }

  subscribe(sessionId: string, listener: () => void) {
    const listeners = this.subscribers.get(sessionId) ?? new Set();
    this.subscribers.set(sessionId, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.subscribers.delete(sessionId);
    };
  }

  private notify(sessionId: string) {
    for (const notify of this.subscribers.get(sessionId) ?? []) notify();
  }

  private activeStatus(run: ActiveRun) {
    return { activeRunId: run.id, status: run.abortRequested ? "aborting" : "running" };
  }

  private record(run: ActiveRun, message: NativeMessage): PersistedMessage {
    return {
      sessionId: run.session.sessionId,
      seq: run.nextSeq(),
      messageId: randomUUID(),
      message,
    };
  }

  private queueEvent(run: ActiveRun, event: RunEvent) {
    const seq = run.nextSeq();
    run.writes.push(() => this.store.insertEvent(run.session.sessionId, run.id, seq, event));
  }

  private flush(run: ActiveRun, commit?: () => void) {
    this.store.write(() => {
      for (const write of run.writes) write();
      commit?.();
    });
    run.writes.length = 0;
    this.notify(run.session.sessionId);
  }

  private async execute(run: ActiveRun, runtime: ServerRuntime) {
    const { session } = run;
    const { sessionId } = session;
    let stopReason: Assistant["stopReason"] | undefined;
    let failed = false;
    let question: PendingQuestion | undefined;
    let suspendedLesson: StoredSession["lesson"] | undefined;
    const results: PersistedMessage[] = [];
    const originalHint = session.lesson.hint;
    let recordedHint = originalHint;
    let precedingPublic = "";
    const inspect = (message: Assistant) => {
      const candidate = publicCandidate(message);
      const contiguous = assistantText(message);
      if (!candidate.trim()) return [];
      const locks = [...run.locks, ...draftedLocks(message)];
      return locks.map((lock) => ({
        lock,
        match:
          detectAnswerLeak(candidate, lock) ??
          (contiguous && contiguous !== candidate
            ? detectAnswerLeak(contiguous, lock)
            : undefined) ??
          (precedingPublic
            ? detectAnswerLeak(`${precedingPublic}\n${candidate}`, lock)
            : undefined),
      }));
    };

    const saveQuestionProgress = () => {
      const next = session.lesson.hint;
      const previous = recordedHint;
      recordedHint = next;
      if (
        !previous ||
        !next ||
        next.toolCallId !== previous.toolCallId ||
        next.wrongAttempts <= previous.wrongAttempts
      )
        return;
      this.queueEvent(run, {
        type: "answer_failed",
        toolCallId: next.toolCallId,
        consecutive: next.wrongAttempts,
      });
      if (next.level !== previous.level) {
        this.queueEvent(run, {
          type: "hint_advanced",
          toolCallId: next.toolCallId,
          hintLevel: next.level,
          reason: "failed_attempts",
        });
        if (session.lesson.retryCheck)
          session.lesson = {
            ...session.lesson,
            suspended: session.lesson.retryCheck,
            retryCheck: undefined,
          };
      }
      if (session.lesson.suspended && session.lesson.suspended.answer === undefined)
        session.pendingToolCallId = next.toolCallId;
    };

    const persistTurn = () => {
      const current = run.slot;
      if (!current) return;
      const { message, messageId, seq } = current;
      // pi skips an aborted/error assistant as a whole. Never persist results
      // from that assistant's batch; earlier completed batches remain paired.
      const { errorMessage: _providerError, ...native } = message;
      stopReason = run.abortRequested ? "aborted" : native.stopReason;
      const checks = inspect(message);
      const blocked = checks.some(({ match }) => !!match);
      for (const { lock, match } of checks) {
        this.queueEvent(run, {
          type: "answer_check",
          toolCallId: lock.toolCallId,
          messageSeq: seq,
          match,
          outcome: !match
            ? "clear"
            : lock.revealed
              ? "blocked_after_reveal"
              : "blocked_before_reveal",
        });
      }
      if (!blocked) precedingPublic += `\n${publicCandidate(message)}`;
      // Drop the candidate itself, not just its text projection. SSE, X-Ray and
      // eval all read the same durable, publishable native transcript.
      const record = {
        sessionId,
        messageId,
        seq,
        message: { ...native, stopReason, content: blocked ? [] : native.content },
      };
      run.writes.push(() => this.store.insertMessage(record, run.id));
      if (!blocked && stopReason !== "aborted" && stopReason !== "error") {
        for (const result of results)
          run.writes.push(() => this.store.insertMessage(result, run.id));
      }
      run.slot = undefined;
      results.length = 0;
    };

    try {
      // At level 3 the runtime supplies the button instruction, not a model turn.
      if (!run.abortRequested && !(run.hintOnly && originalHint?.level === 3)) {
        const teacher = runtime.teacher(session.arm);
        if (teacher.arm !== session.arm) throw new Error("Teacher configuration arm mismatch");
        // A tool-capable reply can draft its first lock after emitting text.
        // Never expose those deltas before the draft has been checked too.
        run.bufferDrafts =
          teacher.committedKeyEnabled &&
          teacher.tools.some(({ name }) => name === "ask_check" || name === "pose_problem");
        const answered = session.lesson.suspended;
        const correct =
          run.hintOnly || answered?.answer === undefined
            ? undefined
            : runtime.judgeAnswer?.(answered);
        const lesson =
          typeof correct === "boolean"
            ? applyCheckTransition(session.lesson, { type: "judge", correct })
            : session.lesson;
        const ledger = observeRequests({
          database: this.store.database,
          sessionId,
          runId: run.id,
          round: session.round,
          systemPrefix: teacher.systemPrefix,
          nextSeq: run.nextSeq,
          enqueue: (write) => run.writes.push(write),
          streamFn: runtime.streamFn,
        });
        const wired = createRunAgent(
          sessionId,
          teacher,
          runtime.model,
          ledger.stream,
          this.store.messages(sessionId).map(({ message }) => message),
          lesson,
          runtime.thinkingLevel,
          runtime.onToolExecuting &&
            ((toolCallId, toolName) => {
              run.runningTool = { toolCallId, toolName };
              this.notify(sessionId);
              return runtime.onToolExecuting?.(toolCallId, toolName);
            }),
          (toolCallId) => !!this.store.commitmentMetadata(sessionId, toolCallId),
          {
            hintOnly:
              run.hintOnly ||
              (correct === false &&
                lesson.suspended !== undefined &&
                lesson.hint?.level !== originalHint?.level),
            blocks: (message) => inspect(message).some(({ match }) => !!match),
          },
        );
        run.agent = wired.agent;
        const onEvent = (event: AgentEvent) => {
          if (event.type === "message_start" && event.message.role === "assistant") {
            run.slot ??= { seq: run.nextSeq(), messageId: randomUUID(), message: event.message };
          }
          if (event.type === "message_update" && event.message.role === "assistant" && run.slot) {
            run.slot.message = event.message;
            this.notify(sessionId);
          }
          if (event.type === "message_end" && event.message.role === "assistant" && run.slot) {
            const message = event.message;
            if (message.stopReason === "error") runtime.onRunError?.(run.id, message.errorMessage);
            ledger.finish(message, run.abortRequested);
            if (
              assistantText(message) ||
              (message.stopReason !== "aborted" && message.stopReason !== "error")
            ) {
              run.slot.message = message;
            } else {
              run.slot.message = { ...message, content: run.slot.message.content };
            }
          }
          if (event.type === "tool_execution_start") {
            this.queueEvent(run, {
              type: "tool_start",
              toolCallId: event.toolCallId,
              toolName: event.toolName,
            });
          }
          if (event.type === "tool_execution_end") {
            if (run.runningTool?.toolCallId === event.toolCallId) {
              run.runningTool = undefined;
              this.notify(sessionId);
            }
            this.queueEvent(run, {
              type: "tool_end",
              toolCallId: event.toolCallId,
              toolName: event.toolName,
              isError: event.isError,
            });
          }
          if (event.type === "message_end" && event.message.role === "toolResult") {
            // The learner's POST provides the one actual result for the suspended call.
            if (event.message.toolCallId !== wired.pending()?.toolCallId)
              results.push(this.record(run, event.message));
          }
          if (event.type === "turn_end") {
            const pending = wired.pending();
            persistTurn();
            if (stopReason !== "aborted" && stopReason !== "error") {
              question = pending;
              if (question) suspendedLesson = wired.lesson();
              else {
                const updated = wired.lesson();
                // A graded failed check stays available for the next bound attempt.
                // If this continuation had already reopened it for a hint, keep that binding.
                session.lesson =
                  session.pendingToolCallId && updated.retryCheck
                    ? { ...updated, suspended: updated.retryCheck, retryCheck: undefined }
                    : updated;
                saveQuestionProgress();
              }
            }
            // A suspended question and its terminal marker become visible together.
            if (!question) this.flush(run, () => this.store.save(session));
          }
        };
        wired.agent.subscribe(onEvent);
        try {
          await wired.agent.continue();
        } finally {
          ledger.finish(undefined, run.abortRequested);
        }
      }
    } catch (error) {
      runtime.onRunError?.(run.id, error);
      failed = true;
    }

    try {
      if (run.slot) {
        run.slot.message = {
          ...run.slot.message,
          stopReason: run.abortRequested ? "aborted" : "error",
        };
        persistTurn();
      }
      if (run.abortRequested || stopReason === "aborted") {
        session.status = "aborted";
        this.queueEvent(run, { type: "run_aborted" });
      } else if (failed || stopReason === "error") {
        this.queueEvent(run, { type: "run_error" });
      } else if (question) {
        const seq = run.nextSeq();
        const pending = question;
        const durableLesson = suspendedLesson;
        const key = durableLesson?.suspended?.committedKey;
        if (!durableLesson) throw new Error("Missing suspended lesson state");
        session.lesson = durableLesson;
        session.pendingToolCallId = pending.toolCallId;
        run.writes.push(() => {
          if (key)
            this.store.insertCommitment(
              sessionId,
              pending.toolCallId,
              run.id,
              seq,
              key,
              durableLesson.suspended?.answerPoints,
            );
          this.store.insertEvent(sessionId, run.id, seq, { type: "awaiting_input", ...pending });
        });
      } else if (session.pendingToolCallId && session.lesson.suspended) {
        const hintLevel = session.lesson.hint?.level ?? 0;
        this.queueEvent(run, {
          type: "awaiting_input",
          toolCallId: session.pendingToolCallId,
          toolName: session.lesson.suspended.kind,
          hintLevel,
          canReveal: hintLevel === 3,
          instruction:
            hintLevel === 3 ? "你可以继续作答，或点击「看解析」查看这道题的解析。" : undefined,
        });
      } else {
        this.queueEvent(run, { type: "run_end" });
      }
      this.flush(run, () => this.store.save(session));
    } finally {
      this.active.delete(sessionId);
      this.notify(sessionId);
    }
  }
}
