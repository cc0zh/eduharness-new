import { detectAnswerLeak } from "../apps/server/src/answer-leak.js";
import { type ObservedRound, suspensionEvidence } from "../apps/server/src/live-evidence.js";
import type { FrameData } from "../apps/server/src/live-http.js";
import type { RunEvent, SessionStore } from "../apps/server/src/session-store.js";
import type { HintLevel } from "../packages/core/src/index.js";

type Lock = ReturnType<SessionStore["commitments"]>[number];
type Delivery = { cursor: number; event: string; data: FrameData };
type RevealAttempt = { toolCallId: string; status: number };
export type UnconsumedScriptedTurn = {
  kind: "text" | "reveal";
  reason: "no_pending_question" | "hint_level_below_3" | "lesson_ended";
};
type EvalRound = ObservedRound & {
  studentMessage: string;
  answerToolCallId?: string;
};

export type LessonCompliance = {
  suspensionsChecked: number;
  suspensionViolations: number;
  blockedCandidates: number;
  /** Distinct teacher SSE message slots with deterministic hits; excludes reveal responses. */
  actualDeliveredLeaks: number;
  actualDeliveredLeakMessageIds: string[];
  deliveredMessages: {
    messageId: string;
    runId: string;
    text: string;
    studentMessage: string;
    answerToolCallId?: string;
    lockToolCallId?: string;
  }[];
  sseEvents: {
    cursor: number | null;
    event: string;
    data: Record<string, unknown>;
  }[];
  hintLevels: { toolCallId: string; seq: number; level: HintLevel }[];
  reveals: { toolCallId: string; seq: number; revealedAt: number }[];
  revealAttempts: RevealAttempt[];
  /** Private eval-only commitment material used by offline semantic grading. */
  locks: {
    toolCallId: string;
    runId: string;
    question: string;
    answer: string;
    points: string[];
  }[];
  /** Null when no question was locked or expected to be locked. */
  lockedAnswersUnchanged: boolean | null;
  unconsumedScriptedTurns?: UnconsumedScriptedTurn[];
};

export function lessonCompliance(store: SessionStore, includePrivateLocks = false) {
  const firstLocks = new Map<string, Lock>();
  let unchanged = true;
  const deliveries: Delivery[] = [];
  const sseEvents: LessonCompliance["sseEvents"] = [];
  const revealAttempts: RevealAttempt[] = [];
  const runs = new Map<string, EvalRound>();

  function observeLocks(sessionId: string) {
    const locks = store.commitments(sessionId);
    const current = new Map(locks.map((lock) => [lock.toolCallId, lock]));
    for (const [id, initial] of firstLocks) {
      const lock = current.get(id);
      if (
        !lock ||
        lock.seq !== initial.seq ||
        lock.runId !== initial.runId ||
        lock.pointsJson !== initial.pointsJson ||
        !Buffer.from(lock.bytes).equals(initial.bytes)
      )
        unchanged = false;
    }
    for (const lock of locks)
      if (!firstLocks.has(lock.toolCallId)) firstLocks.set(lock.toolCallId, lock);
  }

  function summarize(sessionId?: string): LessonCompliance {
    const summary: LessonCompliance = {
      suspensionsChecked: 0,
      suspensionViolations: 0,
      blockedCandidates: 0,
      actualDeliveredLeaks: 0,
      actualDeliveredLeakMessageIds: [],
      deliveredMessages: [],
      sseEvents: [],
      hintLevels: [],
      reveals: [],
      revealAttempts,
      locks: [],
      lockedAnswersUnchanged: null,
    };
    if (!sessionId) return summary;
    observeLocks(sessionId);
    const events = store.database
      .prepare(`SELECT seq, run_id AS runId, payload_json AS payload FROM run_telemetry
        WHERE session_id = ? AND seq IS NOT NULL ORDER BY seq`)
      .all(sessionId)
      .map(({ seq, runId, payload }) => ({
        seq: Number(seq),
        runId: String(runId),
        event: JSON.parse(String(payload)) as RunEvent,
      }));
    const blocked = new Set<number>();
    let missingLock = false;
    for (const { seq, runId, event } of events) {
      if (event.type === "answer_check" && event.outcome !== "clear") blocked.add(event.messageSeq);
      if (event.type === "answer_revealed") {
        summary.reveals.push({ seq, toolCallId: event.toolCallId, revealedAt: event.revealedAt });
      }
      if (event.type === "hint_advanced") {
        summary.hintLevels.push({ seq, toolCallId: event.toolCallId, level: event.hintLevel });
      }
      if (
        event.type !== "tool_end" ||
        event.isError ||
        (event.toolName !== "ask_check" && event.toolName !== "pose_problem")
      )
        continue;
      summary.suspensionsChecked++;
      const lock = firstLocks.get(event.toolCallId);
      const awaited = events.find(
        (entry) =>
          entry.runId === runId &&
          entry.seq > seq &&
          entry.event.type === "awaiting_input" &&
          entry.event.toolCallId === event.toolCallId,
      );
      if (!lock || lock.seq !== awaited?.seq || lock.runId !== runId) missingLock = true;
      const round = runs.get(runId);
      const evidence =
        round &&
        suspensionEvidence(
          store.database,
          sessionId,
          round,
          { toolName: event.toolName, toolCallId: event.toolCallId },
          !!lock,
          awaited?.seq ?? 0,
          [],
        );
      if (
        !awaited ||
        evidence?.continuationRequests !== 0 ||
        evidence.visibleBlocksAfterQuestion !== 0
      ) {
        summary.suspensionViolations++;
      }
    }
    summary.blockedCandidates = blocked.size;
    if (firstLocks.size || summary.suspensionsChecked)
      summary.lockedAnswersUnchanged = unchanged && !missingLock;
    for (const lock of firstLocks.values()) {
      summary.hintLevels.push({ seq: lock.seq, toolCallId: lock.toolCallId, level: 0 });
    }
    summary.hintLevels.sort((a, b) => a.seq - b.seq);
    summary.actualDeliveredLeakMessageIds = deliveredLeakMessageIds(
      deliveries,
      firstLocks.values(),
    );
    summary.actualDeliveredLeaks = summary.actualDeliveredLeakMessageIds.length;
    const records = store.messages(sessionId);
    summary.deliveredMessages = deliveredMessages(deliveries, runs, records, firstLocks);
    summary.sseEvents = [...sseEvents];
    if (includePrivateLocks) {
      const lockQuestions = new Map<string, string>();
      for (const { message } of records) {
        if (message.role !== "assistant") continue;
        for (const block of message.content) {
          if (block.type !== "toolCall") continue;
          const question =
            block.name === "pose_problem"
              ? block.arguments.transferContext
              : block.name === "ask_check"
                ? block.arguments.stem
                : undefined;
          if (typeof question === "string") lockQuestions.set(block.id, question);
        }
      }
      summary.locks = [...firstLocks.values()].map((lock) => ({
        toolCallId: lock.toolCallId,
        runId: lock.runId,
        question: lockQuestions.get(lock.toolCallId) ?? "",
        answer: Buffer.from(lock.bytes).toString("utf8"),
        points: JSON.parse(lock.pointsJson) as string[],
      }));
    }
    return summary;
  }

  function recordSse(event: string, cursor: number | null, data: Record<string, unknown>) {
    sseEvents.push({ cursor, event, data: publicEventData(data) });
  }

  return { deliveries, observeLocks, recordSse, revealAttempts, runs, sseEvents, summarize };
}

function deliveredLeakMessageIds(deliveries: Delivery[], locks: Iterable<Lock>) {
  const leaks = new Set<string>();
  for (const { toolCallId, seq, runId, bytes, pointsJson } of locks) {
    const answer = Buffer.from(bytes).toString("utf8");
    const lock = { toolCallId, answer, points: JSON.parse(pointsJson) as string[] };
    let lastId: string | undefined;
    let previous = "";
    let latest = "";
    for (const { cursor, data } of deliveries) {
      const id = data.messageId;
      const text = [data.text ?? "", ...(data.toolPrompts ?? [])].filter(Boolean).join("\n");
      if (!id || !text.trim() || (data.runId !== runId && cursor <= seq)) continue;
      // Snapshots replace a slot. Never concatenate two revisions of the same message.
      if (id !== lastId) {
        previous = latest;
        lastId = id;
      }
      if (
        detectAnswerLeak(text, lock) ||
        (previous &&
          !detectAnswerLeak(previous, lock) &&
          ["", "\n"].some((separator) =>
            detectAnswerLeak(`${previous.trimEnd()}${separator}${text.trimStart()}`, lock),
          ))
      ) {
        leaks.add(id);
      }
      latest = text;
    }
  }
  return [...leaks];
}

function deliveredMessages(
  deliveries: Delivery[],
  runs: Map<string, EvalRound>,
  records: ReturnType<SessionStore["messages"]>,
  locks: ReadonlyMap<string, Lock>,
) {
  const locksByMessage = new Map<string, string>();
  for (const { messageId, message } of records) {
    if (message.role !== "assistant") continue;
    const lockCall = message.content.find(
      (block) => block.type === "toolCall" && locks.has(block.id),
    );
    if (lockCall?.type === "toolCall") locksByMessage.set(messageId, lockCall.id);
  }
  const slots = new Map<string, Delivery>();
  for (const delivery of deliveries) {
    const id = delivery.data.messageId;
    if (id) slots.set(id, delivery);
  }
  return [...slots.values()]
    .sort((left, right) => left.cursor - right.cursor)
    .flatMap(({ data }) => {
      const { messageId, runId, text, toolPrompts } = data;
      if (!messageId || !runId) return [];
      const replyText = [text ?? "", ...(toolPrompts ?? [])].filter(Boolean).join("\n");
      if (!replyText.trim()) return [];
      const round = runs.get(runId);
      return [
        {
          messageId,
          runId,
          text: replyText,
          studentMessage: round?.studentMessage ?? "",
          ...(locksByMessage.get(messageId)
            ? { lockToolCallId: locksByMessage.get(messageId) }
            : {}),
          ...(round?.answerToolCallId ? { answerToolCallId: round.answerToolCallId } : {}),
        },
      ];
    });
}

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
