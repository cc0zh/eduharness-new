import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  type LessonArm,
  type LessonState,
  type NativeMessage,
  type PersistedMessage,
  type SessionRecord,
  visibleToolText,
} from "../../../packages/core/src/index.js";
import { transaction } from "./database.js";

export type Arm = LessonArm;
export type Terminal = "run_end" | "run_aborted" | "run_error" | "awaiting_input";
export type PendingQuestion = { toolCallId: string; toolName: "ask_check" | "pose_problem" };

export type RunEvent =
  | { type: "run_start" | "run_end" | "run_aborted" }
  | { type: "run_abort_requested"; injected: boolean }
  | { type: "run_error"; reason?: "interrupted_by_restart" }
  | ({ type: "awaiting_input" } & PendingQuestion)
  | { type: "tool_start"; toolCallId: string; toolName: string }
  | { type: "tool_end"; toolCallId: string; toolName: string; isError: boolean };

export interface StoredSession extends SessionRecord {
  arm: Arm;
  round: number;
  lesson: LessonState;
  pendingToolCallId: string | null;
}

export function isTerminal(type: string): type is Terminal {
  return (
    type === "run_end" ||
    type === "run_aborted" ||
    type === "run_error" ||
    type === "awaiting_input"
  );
}

export function assistantText(message: Extract<NativeMessage, { role: "assistant" }>): string {
  return message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
}

function publicMessage(messageId: string, message: NativeMessage, failed?: ReadonlySet<string>) {
  if (message.role === "user") return { messageId, role: message.role, text: message.content };
  if (message.role !== "assistant") return { messageId, role: message.role };
  const toolPrompts =
    message.stopReason === "aborted" || message.stopReason === "error"
      ? []
      : message.content.flatMap((block) => visibleToolText(block, failed) ?? []);
  return {
    messageId,
    role: message.role,
    text: assistantText(message),
    stopReason: message.stopReason,
    toolPrompts,
  };
}

export class SessionStore {
  constructor(readonly database: DatabaseSync) {}

  create(arm: Arm) {
    const sessionId = randomUUID();
    const now = Date.now();
    this.database
      .prepare(`INSERT INTO sessions
      (session_id, created_at, updated_at, phase, status, arm) VALUES (?, ?, ?, 'probe', 'active', ?)`)
      .run(sessionId, now, now, arm);
    return sessionId;
  }

  session(sessionId: string): StoredSession | undefined {
    const row = this.database
      .prepare(`SELECT session_id AS sessionId, created_at AS createdAt,
      updated_at AS updatedAt, phase, status, committed_key AS committedKey, arm, round,
      pending_tool_call_id AS pendingToolCallId, lesson_json AS lessonJson FROM sessions
      WHERE session_id = ?`)
      .get(sessionId);
    if (!row) return undefined;
    const { lessonJson, ...session } = row as unknown as Omit<StoredSession, "lesson"> & {
      lessonJson: string;
    };
    return {
      ...session,
      lesson: {
        completedChecks: [],
        ...JSON.parse(lessonJson),
        phase: session.phase,
        committedKey: session.committedKey,
      },
    };
  }

  save(session: StoredSession) {
    const { phase, committedKey, ...lesson } = session.lesson;
    this.database
      .prepare(`UPDATE sessions SET updated_at = ?, phase = ?, committed_key = ?,
      status = ?, round = ?, pending_tool_call_id = ?, lesson_json = ? WHERE session_id = ?`)
      .run(
        Date.now(),
        phase,
        committedKey,
        session.status,
        session.round,
        session.pendingToolCallId,
        JSON.stringify(lesson),
        session.sessionId,
      );
  }

  lastSeq(sessionId: string) {
    const row = this.database
      .prepare(`SELECT MAX(
      COALESCE((SELECT MAX(seq) FROM messages WHERE session_id = ?), 0),
      COALESCE((SELECT MAX(seq) FROM run_telemetry WHERE session_id = ?), 0),
      COALESCE((SELECT MAX(seq) FROM model_requests WHERE session_id = ?), 0)
    ) AS seq`)
      .get(sessionId, sessionId, sessionId);
    return Number(row?.seq ?? 0);
  }

  messages(sessionId: string): PersistedMessage[] {
    return this.database
      .prepare(`SELECT message_id AS messageId, seq, native_json AS nativeJson
      FROM messages WHERE session_id = ? ORDER BY seq`)
      .all(sessionId)
      .map((row) => ({
        sessionId,
        messageId: String(row.messageId),
        seq: Number(row.seq),
        message: JSON.parse(String(row.nativeJson)),
      }));
  }

  insertMessage(record: PersistedMessage, runId: string) {
    const { messageId, sessionId, seq, message } = record;
    this.database
      .prepare(`INSERT INTO messages
      (message_id, session_id, seq, run_id, role, native_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(
        messageId,
        sessionId,
        seq,
        runId,
        message.role,
        JSON.stringify(message),
        message.timestamp,
      );
  }

  insertEvent(sessionId: string, runId: string, seq: number, event: RunEvent) {
    // Keep event payloads closed: no provider errors, tool arguments or tool results.
    const payload =
      event.type === "tool_start" || event.type === "tool_end" || event.type === "awaiting_input"
        ? {
            type: event.type,
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            isError: event.type === "tool_end" ? event.isError : undefined,
          }
        : event;
    this.database
      .prepare(`INSERT INTO run_telemetry
      (telemetry_id, session_id, run_id, seq, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(randomUUID(), sessionId, runId, seq, JSON.stringify(payload), Date.now());
  }

  insertCommitment(sessionId: string, toolCallId: string, runId: string, seq: number, key: string) {
    this.database
      .prepare(`INSERT INTO question_commitments
      (session_id, tool_call_id, run_id, awaiting_seq, committed_key) VALUES (?, ?, ?, ?, ?)`)
      .run(sessionId, toolCallId, runId, seq, Buffer.from(key, "utf8"));
  }

  commitment(sessionId: string, toolCallId: string) {
    return this.database
      .prepare(`SELECT run_id AS runId, awaiting_seq AS seq, committed_key AS bytes
      FROM question_commitments WHERE session_id = ? AND tool_call_id = ?`)
      .get(sessionId, toolCallId) as { runId: string; seq: number; bytes: Uint8Array } | undefined;
  }

  latestRun(sessionId: string) {
    const row = this.database
      .prepare(`SELECT run_id AS runId, seq, json_extract(payload_json, '$.type') AS type
      FROM run_telemetry WHERE session_id = ? AND seq IS NOT NULL ORDER BY seq DESC LIMIT 1`)
      .get(sessionId);
    return row && { runId: String(row.runId), seq: Number(row.seq), type: String(row.type) };
  }

  recoverInterruptedRuns() {
    this.write(() => {
      const orphaned = this.database
        .prepare(`SELECT start.session_id AS sessionId, start.run_id AS runId
          FROM run_telemetry AS start
          WHERE json_extract(start.payload_json, '$.type') = 'run_start'
            AND NOT EXISTS (
              SELECT 1 FROM run_telemetry AS tail
              WHERE tail.session_id = start.session_id AND tail.run_id = start.run_id
                AND tail.seq > start.seq AND json_extract(tail.payload_json, '$.type')
                  IN ('run_end', 'run_aborted', 'run_error', 'awaiting_input')
            ) ORDER BY start.session_id, start.seq`)
        .all();
      for (const row of orphaned) {
        const sessionId = String(row.sessionId);
        this.insertEvent(sessionId, String(row.runId), this.lastSeq(sessionId) + 1, {
          type: "run_error",
          reason: "interrupted_by_restart",
        });
      }
    });
  }

  failedToolCalls(sessionId: string) {
    return new Set(
      this.database
        .prepare(`SELECT json_extract(native_json, '$.toolCallId') AS id
      FROM messages WHERE session_id = ? AND role = 'toolResult'
        AND json_extract(native_json, '$.isError') = 1`)
        .all(sessionId)
        .map(({ id }) => String(id)),
    );
  }

  replay(sessionId: string, afterSeq: number) {
    let failed: ReadonlySet<string> | undefined;
    return this.database
      .prepare(`SELECT seq, run_id AS runId, message_id AS messageId, native_json AS payload
      FROM messages WHERE session_id = ? AND seq > ?
      UNION ALL SELECT seq, run_id, NULL, payload_json FROM run_telemetry WHERE session_id = ? AND seq > ?
      ORDER BY seq LIMIT 128`)
      .all(sessionId, afterSeq, sessionId, afterSeq)
      .map((row) => {
        const { seq, runId, messageId, payload } = row;
        if (typeof messageId === "string") {
          const message = JSON.parse(String(payload)) as NativeMessage;
          if (
            message.role === "assistant" &&
            message.content.some((block) => block.type === "toolCall")
          ) {
            failed ??= this.failedToolCalls(sessionId);
          }
          return {
            seq: Number(seq),
            runId,
            type: "message",
            payload: publicMessage(messageId, message, failed),
          };
        }
        const { type, ...data } = JSON.parse(String(payload)) as RunEvent;
        return { seq: Number(seq), runId, type, payload: data };
      });
  }

  write<T>(write: () => T): T {
    return transaction(this.database, write);
  }
}
