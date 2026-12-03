import { createHash, randomUUID } from "node:crypto";
import type { Agent, AgentEvent } from "@earendil-works/pi-agent-core";
import {
  applyCheckTransition,
  type HintLevel,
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
  type LearnerAction,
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
      submissionId?: string;
    };

type Slot = { messageId: string; seq: number; message: Assistant };
type ScopedLock = AnswerLock & { seq: number };
const tailLimit = 256;
function questionActions(level: HintLevel): readonly LearnerAction[] {
  return level === 3 ? ["retry", "reveal"] : ["retry", "request_hint"];
}

class ActiveRun {
  readonly id = randomUUID();
  legacySubmission?: { fingerprint: string; acceptedSeq: number };
  agent?: Agent;
  abortRequested = false;
  runningTool?: { toolCallId: string; toolName: string };
  slot?: Slot;
  bufferDrafts = true;
  readonly writes: (() => void)[] = [];

  constructor(
    readonly session: StoredSession,
    private seq: number,
    readonly locks: readonly ScopedLock[],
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
    if (!turn) return { code: 400 as const, body: { error: "invalid_turn" } };
    const session = this.store.session(sessionId);
    if (!session) return { code: 404 as const, body: { error: "session_not_found" } };
    // An explicit submission ID is durable; without one, identical payloads
    // identify double-clicks only during the active run, not a later attempt.
    const fingerprint =
      turn.kind === "tool_answer"
        ? createHash("sha256")
            .update(JSON.stringify([turn.toolCallId, turn.answer, turn.thinking, turn.confidence]))
            .digest("hex")
        : undefined;
    const submissionId =
      turn.kind === "tool_answer" && turn.submissionId ? `client:${turn.submissionId}` : undefined;
    const receipt = submissionId && this.store.answerSubmission(sessionId, submissionId);
    if (receipt) {
      if (receipt.fingerprint !== fingerprint)
        return { code: 409 as const, body: { error: "submission_id_conflict" } };
      return {
        code: 202 as const,
        body: { runId: receipt.runId, acceptedSeq: receipt.acceptedSeq, duplicate: true },
      };
    }
    const existing = this.active.get(sessionId);
    if (existing) {
      const legacy = existing.legacySubmission;
      if (!submissionId && legacy && legacy.fingerprint === fingerprint) {
        return {
          code: 202 as const,
          body: { runId: existing.id, acceptedSeq: legacy.acceptedSeq, duplicate: true },
        };
      }
      return { code: 409 as const, body: this.activeStatus(existing) };
    }
    if (session.status === "completed")
      return { code: 409 as const, body: { error: "session_completed" } };
    if (!this.runtime) return { code: 503 as const, body: { error: "runtime_not_configured" } };

    const { lesson, pendingToolCallId } = session;
    const available = pendingToolCallId;
    const help =
      turn.kind === "help" ||
      (available && isHelpRequest(turn.kind === "message" ? turn.text : turn.answer));
    const question = pendingToolCallId ? lesson.suspended : undefined;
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

    const commitments = this.store.commitments(sessionId);
    if (
      help &&
      (!question ||
        !available ||
        !lesson.hint ||
        !commitments.some(({ toolCallId }) => toolCallId === available))
    )
      return { code: 409 as const, body: { error: "no_pending_question" } };
    const revealed = new Set(this.store.reveals(sessionId).map(({ toolCallId }) => toolCallId));
    // All committed questions still have their private native history in the
    // provider transcript. Correctness and question replacement do not declassify them.
    const locks = commitments.map((row) => ({
      toolCallId: row.toolCallId,
      seq: row.seq,
      answer: Buffer.from(row.bytes).toString("utf8"),
      points: JSON.parse(row.pointsJson),
      revealed: revealed.has(row.toolCallId),
    }));
    const run = new ActiveRun(session, this.store.lastSeq(sessionId), locks, !!help);
    const acceptedSeq = this.store.write(() => {
      const now = Date.now();
      session.status = "active";
      session.round += 1;
      if (help && question && available && lesson.hint) {
        const hint = requestHint(lesson.hint);
        session.lesson = { ...lesson, hint };
      }
      if (!help && turn.kind === "tool_answer" && question) {
        // Only the first answer consumes the provider's outstanding tool call.
        // Later attempts use the same question ID but are ordinary native user messages.
        if (!this.store.hasAnswerResult(sessionId, turn.toolCallId)) {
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
        session.lesson = applyCheckTransition(lesson, { type: "answer", answer: turn.answer });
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
      if (submissionId && fingerprint)
        this.store.insertAnswerSubmission(sessionId, submissionId, fingerprint, run.id, record.seq);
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
    if (!submissionId && fingerprint) run.legacySubmission = { fingerprint, acceptedSeq };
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
    const history = this.store.messages(sessionId);
    const tails = new Map<string, { spaced: string; joined: string }>();
    // Derive per-lock, bounded tails from the durable text that actually shipped.
    // This works across runs and server restarts without a second transcript owner.
    const appendPublic = (seq: number, text: string) => {
      if (!text.trim()) return;
      for (const lock of run.locks) {
        if (seq <= lock.seq) continue;
        const prior = tails.get(lock.toolCallId);
        tails.set(lock.toolCallId, {
          spaced: `${prior?.spaced ?? ""}\n${text}`.slice(-tailLimit),
          joined: `${prior?.joined.trimEnd() ?? ""}${text.trimStart()}`.slice(-tailLimit),
        });
      }
    };
    for (const { seq, message } of history) {
      if (message.role === "assistant") appendPublic(seq, assistantText(message));
    }
    const acrossBoundary = (
      earlier: string | undefined,
      next: string,
      separator: string,
      lock: AnswerLock,
    ) => {
      if (!earlier?.trim() || !next.trim() || detectAnswerLeak(earlier, lock)) return;
      return detectAnswerLeak(
        `${earlier.trimEnd()}${separator}${next.trimStart().slice(0, tailLimit)}`,
        lock,
      );
    };
    const inspect = (message: Assistant) => {
      const candidate = publicCandidate(message);
      const contiguous = assistantText(message);
      if (!candidate.trim()) return [];
      const locks = [...run.locks, ...draftedLocks(message)];
      return locks.map((lock) => {
        const tail = tails.get(lock.toolCallId);
        const match =
          detectAnswerLeak(candidate, lock) ??
          (contiguous && contiguous !== candidate
            ? detectAnswerLeak(contiguous, lock)
            : undefined) ??
          acrossBoundary(tail?.spaced, candidate, "\n", lock) ??
          acrossBoundary(tail?.joined, contiguous || candidate, "", lock);
        return { lock, match };
      });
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
      }
    };

    const persistTurn = (nextLesson = session.lesson) => {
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
      // Public text/tool arguments are dropped. Retain only successfully executed
      // private verdict calls with closed arguments, and their paired results.
      const grades = new Set(
        results.flatMap(({ message: result }) =>
          result.role === "toolResult" && result.toolName === "transition_phase" && !result.isError
            ? [result.toolCallId]
            : [],
        ),
      );
      const sanitized = native.content.flatMap((block): Assistant["content"] =>
        block.type === "toolCall" && grades.has(block.id)
          ? [
              {
                ...block,
                arguments: {
                  phase: block.arguments.phase,
                  checkPassed: block.arguments.checkPassed,
                },
              },
            ]
          : [],
      );
      if (blocked) {
        // Recovery is a protocol action, not another piece of candidate prose.
        // It still works when the key matches every possible fallback sentence.
        const toolCallId = nextLesson.suspended
          ? (session.pendingToolCallId ?? undefined)
          : undefined;
        const hintLevel = toolCallId ? (nextLesson.hint?.level ?? 0) : 0;
        this.queueEvent(run, {
          type: "answer_blocked",
          toolCallId,
          messageSeq: seq,
          hintLevel,
          actions: toolCallId ? questionActions(hintLevel) : ["continue"],
        });
      }
      const record = {
        sessionId,
        messageId,
        seq,
        message: {
          ...native,
          stopReason:
            blocked &&
            stopReason === "toolUse" &&
            !sanitized.some(({ type }) => type === "toolCall")
              ? ("stop" as const)
              : stopReason,
          content: blocked ? sanitized : native.content,
        },
      };
      appendPublic(seq, assistantText(record.message));
      run.writes.push(() => this.store.insertMessage(record, run.id));
      if (stopReason !== "aborted" && stopReason !== "error") {
        for (const result of results) {
          if (
            !blocked ||
            (result.message.role === "toolResult" && grades.has(result.message.toolCallId))
          )
            run.writes.push(() => this.store.insertMessage(result, run.id));
        }
      }
      run.slot = undefined;
      results.length = 0;
    };

    try {
      // At level 3 the runtime supplies a reveal action, not a model turn.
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
          history.map(({ message }) => message),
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
            persistTurn(run.abortRequested ? session.lesson : wired.lesson());
            if (stopReason !== "aborted" && stopReason !== "error") {
              question = pending;
              if (question) suspendedLesson = wired.lesson();
              else {
                session.lesson = wired.lesson();
                if (!session.lesson.suspended) session.pendingToolCallId = null;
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
      // Stop/error/no verdict must not consume the learner's question. Only a
      // completed judgement can close it; an ungraded attempt is not a failure.
      if (session.lesson.suspended?.answer !== undefined) {
        session.lesson = {
          ...session.lesson,
          suspended: { ...session.lesson.suspended, answer: undefined },
        };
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
          this.store.insertEvent(sessionId, run.id, seq, {
            type: "awaiting_input",
            ...pending,
            actions: questionActions(0),
          });
        });
      } else if (session.pendingToolCallId && session.lesson.suspended) {
        const hintLevel = session.lesson.hint?.level ?? 0;
        this.queueEvent(run, {
          type: "awaiting_input",
          toolCallId: session.pendingToolCallId,
          toolName: session.lesson.suspended.kind,
          hintLevel,
          canReveal: hintLevel === 3,
          actions: questionActions(hintLevel),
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
