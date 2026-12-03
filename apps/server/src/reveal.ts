import type { QuestionProjection } from "../../../packages/core/src/index.js";
import type { SessionStore, StoredSession } from "./session-store.js";

export function questionProjection(
  store: SessionStore,
  session: StoredSession,
): QuestionProjection {
  const { pendingToolCallId, lesson, sessionId } = session;
  const lock = store.commitmentMetadata(sessionId, lesson.hint?.toolCallId);
  const reveals = store.reveals(sessionId);
  const revealedAt =
    reveals.find((event) => event.toolCallId === lock?.toolCallId)?.revealedAt ?? null;
  const pendingQuestion =
    pendingToolCallId && lesson.suspended
      ? {
          toolCallId: pendingToolCallId,
          toolName: lesson.suspended.kind,
          prompt: lesson.suspended.prompt,
        }
      : null;
  const hintLevel = lesson.hint?.level ?? 0;
  return {
    pendingQuestion,
    hintLevel,
    canReveal:
      !!pendingQuestion && pendingQuestion.toolCallId === lock?.toolCallId && hintLevel === 3,
    revealedAt,
    lockedSeq: lock?.seq ?? null,
    // The durable reveal event is also the session-local redo queue entry and red review marker.
    retryQueue: reveals.map((event) => ({ ...event, status: "surrendered" })),
  };
}

export function revealAnswer(
  store: SessionStore,
  sessionId: string,
  toolCallId: string,
  busy: boolean,
) {
  const session = store.session(sessionId);
  if (!session) return { code: 404 as const, body: { error: "session_not_found" } };
  if (busy) return { code: 409 as const, body: { error: "active_run" } };

  const old = store.reveals(sessionId).find((event) => event.toolCallId === toolCallId);
  if (
    !old &&
    (session.pendingToolCallId !== toolCallId ||
      !session.lesson.suspended ||
      session.lesson.hint?.toolCallId !== toolCallId ||
      session.lesson.hint.level !== 3)
  ) {
    return { code: 409 as const, body: { error: "answer_not_revealable" } };
  }
  const lock = store.commitmentMetadata(sessionId, toolCallId);
  if (!lock) return { code: 409 as const, body: { error: "answer_not_revealable" } };
  const revealedAt = old?.revealedAt ?? Date.now();
  if (!old)
    store.write(() => {
      store.insertEvent(sessionId, lock.runId, store.lastSeq(sessionId) + 1, {
        type: "answer_revealed",
        toolCallId,
        revealedAt,
      });
    });
  const committed = store.commitment(sessionId, toolCallId);
  if (!committed) throw new Error("Missing immutable commitment");
  return {
    code: 200 as const,
    body: {
      toolCallId,
      revealedAt,
      answer: Buffer.from(committed.bytes).toString("utf8"),
      status: "surrendered" as const,
    },
  };
}
