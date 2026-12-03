import { randomUUID } from "node:crypto";
import type { Agent, AgentEvent } from "@earendil-works/pi-agent-core";
import {
  applyCheckTransition,
  assessRuleAnswer,
  type NativeMessage,
  type PersistedMessage,
  projectEvalTranscript,
} from "../../../packages/core/src/index.js";
import { createRunAgent, type ServerRuntime } from "./agent-runtime.js";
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
  | {
      kind: "tool_answer";
      toolCallId: string;
      answer: string;
      thinking: string;
      confidence: number;
    };

type Assistant = Extract<NativeMessage, { role: "assistant" }>;
type Slot = { messageId: string; seq: number; message: Assistant };

class ActiveRun {
  readonly id = randomUUID();
  agent?: Agent;
  abortRequested = false;
  runningTool?: { toolCallId: string; toolName: string };
  slot?: Slot;
  readonly writes: (() => void)[] = [];

  constructor(
    readonly session: StoredSession,
    private seq: number,
  ) {}

  nextSeq = () => ++this.seq;

  snapshot() {
    if (!this.slot) return;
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

    if (
      turn.kind === "tool_answer"
        ? turn.toolCallId !== session.pendingToolCallId || !session.lesson.suspended
        : session.pendingToolCallId !== null
    ) {
      return {
        code: 409 as const,
        body: { error: "pending_answer_mismatch", pendingToolCallId: session.pendingToolCallId },
      };
    }

    const run = new ActiveRun(session, this.store.lastSeq(sessionId));
    const acceptedSeq = this.store.write(() => {
      const now = Date.now();
      session.status = "active";
      session.round += 1;
      if (turn.kind === "message" && session.lesson.ruleRequest) {
        const transcript = projectEvalTranscript(this.store.messages(sessionId));
        const last = transcript.at(-1);
        const attempt = assessRuleAnswer(
          session.lesson.ruleRequest.nodeId,
          session.round,
          last?.role === "teacher" ? String(Number(last.id) + 1) : null,
          turn.text,
          transcript.filter(({ role }) => role === "teacher"),
        );
        session.lesson = {
          ...session.lesson,
          ruleRequest: undefined,
          ruleAttempts: [...(session.lesson.ruleAttempts ?? []), attempt],
        };
      }
      if (turn.kind === "tool_answer" && session.lesson.suspended) {
        this.store.insertMessage(
          this.record(run, {
            role: "toolResult",
            toolCallId: turn.toolCallId,
            toolName: session.lesson.suspended.kind,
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
        session.lesson = applyCheckTransition(session.lesson, {
          type: "answer",
          answer: turn.answer,
        });
        session.pendingToolCallId = null;
      }
      const record = this.record(run, {
        role: "user",
        content: turn.kind === "message" ? turn.text : turn.answer,
        timestamp: now,
        ...(turn.kind === "tool_answer"
          ? { thought: turn.thinking, confidence: turn.confidence }
          : {}),
      });
      this.store.insertMessage(record, run.id);
      this.store.save(session);
      this.store.insertEvent(sessionId, run.id, run.nextSeq(), { type: "run_start" });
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

    const persistTurn = () => {
      const current = run.slot;
      if (!current) return;
      const { message, messageId, seq } = current;
      // pi skips an aborted/error assistant as a whole. Never persist results
      // from that assistant's batch; earlier completed batches remain paired.
      const { errorMessage: _providerError, ...native } = message;
      stopReason = run.abortRequested ? "aborted" : native.stopReason;
      const record = { sessionId, messageId, seq, message: { ...native, stopReason } };
      run.writes.push(() => this.store.insertMessage(record, run.id));
      if (stopReason !== "aborted" && stopReason !== "error") {
        for (const result of results)
          run.writes.push(() => this.store.insertMessage(result, run.id));
      }
      run.slot = undefined;
      results.length = 0;
    };

    try {
      if (!run.abortRequested) {
        const teacher = runtime.teacher(session.arm);
        if (teacher.arm !== session.arm) throw new Error("Teacher configuration arm mismatch");
        const answered = session.lesson.suspended;
        const correct =
          answered?.answer === undefined ? undefined : runtime.judgeAnswer?.(answered);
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
          (toolCallId) => !!this.store.commitment(sessionId, toolCallId),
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
            persistTurn();
            if (stopReason !== "aborted" && stopReason !== "error") {
              question = wired.pending();
              if (question) suspendedLesson = wired.lesson();
              else session.lesson = wired.lesson();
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
          if (key) this.store.insertCommitment(sessionId, pending.toolCallId, run.id, seq, key);
          this.store.insertEvent(sessionId, run.id, seq, { type: "awaiting_input", ...pending });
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
