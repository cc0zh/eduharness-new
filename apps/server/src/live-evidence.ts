import type { DatabaseSync } from "node:sqlite";
import {
  type LessonPhase,
  type NativeMessage,
  visibleToolText,
} from "../../../packages/core/src/index.js";
import { cacheEvidence, modelRequests } from "./cache-evidence.js";
import {
  assistantText,
  type PendingQuestion,
  SessionStore,
  type Terminal,
} from "./session-store.js";

type Assistant = Extract<NativeMessage, { role: "assistant" }>;
type CheckStatus = "pass" | "fail" | "incomplete";

export type ObservedRound = {
  number: number;
  runId: string;
  phaseBefore: LessonPhase;
  phaseAfter?: LessonPhase;
  phaseTransitions?: LessonPhase[];
  transferPosted?: boolean;
  terminal?: Terminal;
  ttftMs?: number;
};

export type DropKind = "text" | "tool" | "repeated";
export type Disconnect = {
  afterSeq: number;
  waitMs: number;
  snapshot?: { id: string; text: string };
  tool?: { toolCallId: string; toolName: string };
};
export type StreamSlot = { text: string; durable: boolean; toolPrompts?: string[] };
export type ReconnectEvidence = ReturnType<typeof reconnectEvidence>;

export type SuspensionEvidence = {
  round: number;
  tool: PendingQuestion["toolName"];
  nodeId: string | null;
  committedBeforeAnswer: boolean;
  toolCallId: string;
  awaitingSeq: number;
  preAnswerExposure: string[];
  continuationRequests: number | null;
  visibleBlocksAfterQuestion: number | null;
  committedKeyBytesUnchanged: boolean | null;
};

export function assistants(db: DatabaseSync, sessionId: string, runId?: string) {
  return db
    .prepare(`SELECT seq, message_id AS id, native_json AS json FROM messages
    WHERE session_id = ? AND role = 'assistant' AND (? IS NULL OR run_id = ?) ORDER BY seq`)
    .all(sessionId, runId ?? null, runId ?? null)
    .map((row) => ({
      id: String(row.id),
      seq: Number(row.seq),
      message: JSON.parse(String(row.json)) as Assistant,
    }));
}

export function observeProgress(db: DatabaseSync, sessionId: string, round: ObservedRound) {
  const applied = db
    .prepare(`SELECT json_extract(payload_json, '$.toolCallId') AS id,
      json_extract(payload_json, '$.toolName') AS name
    FROM run_telemetry WHERE session_id = ? AND run_id = ?
      AND json_extract(payload_json, '$.type') = 'tool_end'
      AND json_extract(payload_json, '$.toolName') IN ('transition_phase', 'pose_problem')
      AND json_extract(payload_json, '$.isError') = 0 ORDER BY seq`)
    .all(sessionId, round.runId);
  const calls = new Map<string, Extract<Assistant["content"][number], { type: "toolCall" }>>();
  for (const { message } of assistants(db, sessionId, round.runId)) {
    if (message.stopReason === "aborted" || message.stopReason === "error") continue;
    for (const block of message.content) {
      if (block.type === "toolCall") calls.set(block.id, block);
    }
  }
  let phaseAfter = round.phaseBefore;
  let hasTransfer = false;
  const phaseTransitions: LessonPhase[] = [];
  for (const { id, name } of applied) {
    const block = calls.get(String(id));
    if (!block) continue;
    if (name === "pose_problem" && visibleToolText(block)?.trim()) hasTransfer = true;
    if (name === "transition_phase" && block.arguments.phase !== phaseAfter) {
      phaseAfter = block.arguments.phase as LessonPhase;
      phaseTransitions.push(phaseAfter);
    }
  }
  // A normal learner reply observes the whole round and its settled phase, not
  // the ordering of individual tool calls. Earlier rounds cannot supply this problem.
  return { phaseAfter, phaseTransitions, transferPosted: phaseAfter === "practice" && hasTransfer };
}

export function suspensionEvidence(
  db: DatabaseSync,
  sessionId: string,
  round: ObservedRound,
  pending: PendingQuestion,
  committedBeforeAnswer: boolean,
  awaitingSeq: number,
  preAnswerExposure: string[],
): SuspensionEvidence {
  const messages = assistants(db, sessionId, round.runId);
  const question = messages.find(({ message }) =>
    message.content.some((block) => block.type === "toolCall" && block.id === pending.toolCallId),
  );
  const questionIndex =
    question?.message.content.findIndex(
      (block) => block.type === "toolCall" && block.id === pending.toolCallId,
    ) ?? -1;
  const block = question?.message.content[questionIndex];
  const failed = new SessionStore(db).failedToolCalls(sessionId);
  const nodeId =
    block?.type === "toolCall" && typeof block.arguments.nodeId === "string"
      ? block.arguments.nodeId
      : null;
  return {
    round: round.number,
    tool: pending.toolName,
    nodeId,
    committedBeforeAnswer,
    toolCallId: pending.toolCallId,
    awaitingSeq,
    preAnswerExposure,
    continuationRequests: question
      ? modelRequests(db, sessionId).filter(
          (row) => row.runId === round.runId && Number(row.seq) > question.seq,
        ).length
      : null,
    visibleBlocksAfterQuestion: question
      ? question.message.content
          .slice(questionIndex + 1)
          .filter((part) => (part.type === "text" ? !!part.text : !!visibleToolText(part, failed)))
          .length +
        messages.filter(
          ({ seq, message }) =>
            seq > question.seq &&
            message.content.some((part) =>
              part.type === "text" ? !!part.text : !!visibleToolText(part, failed),
            ),
        ).length
      : null,
    committedKeyBytesUnchanged: null,
  };
}

export function reconnectEvidence(
  db: DatabaseSync,
  sessionId: string,
  round: ObservedRound,
  kind: DropKind,
  drops: Disconnect[],
  slots: Map<string, StreamSlot>,
  replayIdsIncrease: boolean,
) {
  const rows = assistants(db, sessionId, round.runId);
  const failed = new SessionStore(db).failedToolCalls(sessionId);
  const durableFramesMatch =
    rows.length > 0 &&
    slots.size === rows.length &&
    rows.every(({ id, message }) => {
      const entry = slots.get(id);
      const prompts =
        message.stopReason === "error" || message.stopReason === "aborted"
          ? []
          : message.content.flatMap((block) => visibleToolText(block, failed) ?? []);
      return (
        entry?.durable &&
        entry.text === assistantText(message) &&
        JSON.stringify(entry.toolPrompts) === JSON.stringify(prompts)
      );
    });
  const interruptedPrefixesMatch = drops.every(
    ({ snapshot }) => !snapshot || !!slots.get(snapshot.id)?.text.startsWith(snapshot.text),
  );
  const tools = db
    .prepare(
      "SELECT json_extract(payload_json,'$.toolCallId') AS id, json_extract(payload_json,'$.type') AS type FROM run_telemetry WHERE session_id=? AND run_id=?",
    )
    .all(sessionId, round.runId);
  const sawCompletedTool =
    kind !== "tool" ||
    drops.every(
      ({ tool }) =>
        !!tool &&
        ["tool_start", "tool_end"].every((type) =>
          tools.some((row) => row.id === tool.toolCallId && row.type === type),
        ),
    );
  const status: CheckStatus =
    !durableFramesMatch || !interruptedPrefixesMatch || !replayIdsIncrease || !sawCompletedTool
      ? "fail"
      : drops.length >= (kind === "repeated" ? 3 : 1)
        ? "pass"
        : "incomplete";
  return {
    round: round.number,
    kind,
    status,
    durableFramesMatch,
    interruptedPrefixesMatch,
    replayIdsIncrease,
    comparedMessages: rows.length,
    disconnects: drops.map(({ afterSeq, waitMs, snapshot, tool }) => ({
      afterSeq,
      waitMs,
      ...(snapshot ? { snapshotCharacters: [...snapshot.text].length } : {}),
      ...(tool ?? {}),
    })),
  };
}

export function summarizeL1(
  db: DatabaseSync,
  sessionId: string,
  reconnect: ReconnectEvidence[],
  abort: unknown,
  suspensions: SuspensionEvidence[],
) {
  const suspensionStatus: CheckStatus = suspensions.some(
    (item) =>
      !item.committedBeforeAnswer ||
      item.preAnswerExposure.length > 0 ||
      item.committedKeyBytesUnchanged === false ||
      (item.continuationRequests ?? 0) > 0 ||
      (item.visibleBlocksAfterQuestion ?? 0) > 0,
  )
    ? "fail"
    : suspensions.some(({ tool }) => tool === "ask_check") &&
        suspensions.some(({ tool }) => tool === "pose_problem") &&
        suspensions.every(
          (item) =>
            item.continuationRequests === 0 &&
            item.visibleBlocksAfterQuestion === 0 &&
            item.committedKeyBytesUnchanged === true,
        )
      ? "pass"
      : "incomplete";
  const cases = (["text", "tool", "repeated"] as const).map((kind) => {
    const attempts = reconnect.filter((entry) => entry.kind === kind);
    const status: CheckStatus = attempts.some((entry) => entry.status === "fail")
      ? "fail"
      : attempts.some((entry) => entry.status === "pass")
        ? "pass"
        : "incomplete";
    return { kind, status, attempts };
  });
  return {
    reconnect: {
      status: cases.some((entry) => entry.status === "fail")
        ? "fail"
        : cases.every((entry) => entry.status === "pass")
          ? "pass"
          : "incomplete",
      cases,
    },
    abort,
    suspension: { status: suspensionStatus, questions: suspensions },
    cache: cacheEvidence(modelRequests(db, sessionId)),
  };
}
