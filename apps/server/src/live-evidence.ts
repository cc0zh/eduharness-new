import type { DatabaseSync } from "node:sqlite";
import {
  type LessonPhase,
  type NativeMessage,
  visibleToolText,
} from "../../../packages/core/src/index.js";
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
  terminal?: Terminal;
  ttftMs?: number;
};

export type ReconnectEvidence = {
  round: number;
  afterSeq: number;
  waitMs: number;
  durableFramesMatch: boolean;
  interruptedPrefixMatches: boolean;
  replayIdsIncrease: boolean;
  comparedMessages: number;
};

export type AbortInjection = {
  round: number;
  abortHttpStatus: number;
  immediateNextHttpStatus?: number;
  settledNextHttpStatus?: number;
  nextRunId?: string;
};

export type SuspensionEvidence = {
  round: number;
  tool: PendingQuestion["toolName"];
  nodeId: string | null;
  committedBeforeAnswer: boolean;
  preAnswerViewContainsKey: boolean;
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

export function phaseTransitions(db: DatabaseSync, sessionId: string, runId: string) {
  const applied = new Set(
    db
      .prepare(`SELECT json_extract(payload_json, '$.toolCallId') AS id
    FROM run_telemetry WHERE session_id = ? AND run_id = ?
      AND json_extract(payload_json, '$.type') = 'tool_end'
      AND json_extract(payload_json, '$.toolName') = 'transition_phase'
      AND json_extract(payload_json, '$.isError') = 0`)
      .all(sessionId, runId)
      .map(({ id }) => id),
  );
  return assistants(db, sessionId, runId).flatMap(({ message }) => {
    if (message.stopReason === "aborted" || message.stopReason === "error") return [];
    return message.content.flatMap((block) =>
      block.type === "toolCall" && applied.has(block.id)
        ? [block.arguments.phase as LessonPhase]
        : [],
    );
  });
}

function requests(db: DatabaseSync, sessionId: string) {
  return db
    .prepare(`SELECT seq, run_id AS runId, round, outcome, http_status AS httpStatus,
    system_prefix_hash AS systemHash, tools_hash AS toolsHash, input_tokens AS input,
    output_tokens AS output, cache_read_tokens AS cached, cache_write_tokens AS written,
    usage_source AS usageSource FROM model_requests WHERE session_id = ? ORDER BY seq`)
    .all(sessionId);
}

export function suspensionEvidence(
  db: DatabaseSync,
  sessionId: string,
  round: ObservedRound,
  pending: PendingQuestion,
  committedBeforeAnswer: boolean,
  preAnswerViewContainsKey: boolean,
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
    preAnswerViewContainsKey,
    continuationRequests: question
      ? requests(db, sessionId).filter(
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
  interrupted: { afterSeq: number; waitMs: number; id: string; text: string },
  slots: Map<string, { text: string; durable: boolean }>,
  replayIdsIncrease: boolean,
): ReconnectEvidence {
  const rows = assistants(db, sessionId, round.runId);
  const slot = slots.get(interrupted.id);
  return {
    round: round.number,
    afterSeq: interrupted.afterSeq,
    waitMs: interrupted.waitMs,
    durableFramesMatch:
      rows.length > 0 &&
      slots.size === rows.length &&
      rows.every(({ id, message }) => {
        const entry = slots.get(id);
        return entry?.durable && entry.text === assistantText(message);
      }),
    interruptedPrefixMatches: !!slot?.text.startsWith(interrupted.text),
    replayIdsIncrease,
    comparedMessages: rows.length,
  };
}

export function summarizeL1(
  db: DatabaseSync,
  sessionId: string,
  rounds: ObservedRound[],
  reconnect: ReconnectEvidence | undefined,
  abort: AbortInjection | undefined,
  suspensions: SuspensionEvidence[],
) {
  const rows = requests(db, sessionId);
  const abortRound = rounds.find(({ number }) => abort?.round === number);
  const normalRound =
    rounds.find(
      ({ number, phaseBefore, terminal }) =>
        number !== abort?.round &&
        phaseBefore === abortRound?.phaseBefore &&
        terminal === "run_end",
    ) ?? rounds.find(({ number, terminal }) => number !== abort?.round && terminal === "run_end");
  function output(runId?: string) {
    const attempts = rows.filter((row) => row.runId === runId);
    return attempts.length &&
      attempts.every((row) => row.usageSource === "provider" && row.output !== null)
      ? attempts.reduce((sum, row) => sum + Number(row.output), 0)
      : null;
  }
  const normalOutputTokens = output(normalRound?.runId);
  const abortedOutputTokens = output(abortRound?.runId);
  const savingsRatio =
    normalOutputTokens && abortedOutputTokens !== null
      ? (normalOutputTokens - abortedOutputTokens) / normalOutputTokens
      : null;
  const nextProviderHttpStatuses = rows
    .filter((row) => row.runId === abort?.nextRunId)
    .map((row) => row.httpStatus);
  const nextProvider400Count =
    nextProviderHttpStatuses.includes(null) || !nextProviderHttpStatuses.length
      ? null
      : nextProviderHttpStatuses.filter((status) => status === 400).length;
  const stopStatus: CheckStatus = !abort
    ? "incomplete"
    : abort.abortHttpStatus !== 202 ||
        (abortRound?.terminal && abortRound.terminal !== "run_aborted") ||
        (abort.settledNextHttpStatus !== undefined && abort.settledNextHttpStatus !== 202) ||
        nextProviderHttpStatuses.some((status) => typeof status === "number" && status >= 400) ||
        (savingsRatio !== null && savingsRatio <= 0)
      ? "fail"
      : abortRound?.terminal === "run_aborted" &&
          abort.settledNextHttpStatus === 202 &&
          savingsRatio !== null &&
          nextProvider400Count === 0
        ? "pass"
        : "incomplete";

  const suspensionStatus: CheckStatus = suspensions.some(
    (item) =>
      !item.committedBeforeAnswer ||
      item.preAnswerViewContainsKey ||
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

  const first = rows[0];
  const prefixUnchanged = first
    ? rows.every((row) => row.systemHash === first.systemHash && row.toolsHash === first.toolsHash)
    : null;
  const eligible = rows.filter((row) => Number(row.round) >= 2);
  const missing = eligible.filter(
    (row) =>
      row.usageSource !== "provider" ||
      [row.input, row.cached, row.written, row.output].includes(null),
  );
  const input = eligible.reduce(
    (sum, row) => sum + Number(row.input) + Number(row.cached) + Number(row.written),
    0,
  );
  const rate =
    !missing.length && input
      ? eligible.reduce((sum, row) => sum + Number(row.cached), 0) / input
      : null;
  return {
    reconnect: {
      status: !reconnect
        ? "incomplete"
        : reconnect.durableFramesMatch &&
            reconnect.interruptedPrefixMatches &&
            reconnect.replayIdsIncrease
          ? "pass"
          : "fail",
      evidence: reconnect ?? null,
    },
    abort: {
      status: stopStatus,
      injection: abort ?? null,
      normalRound: normalRound?.number ?? null,
      normalOutputTokens,
      abortedOutputTokens,
      savingsRatio,
      nextProviderHttpStatuses,
      nextProvider400Count,
    },
    suspension: { status: suspensionStatus, questions: suspensions },
    cache: {
      status:
        prefixUnchanged === false || (rate !== null && rate < 0.8)
          ? "fail"
          : prefixUnchanged && rate !== null
            ? "pass"
            : "incomplete",
      prefixUnchanged,
      rt_cache_hit_rate: rate ?? "incomplete",
      eligibleAttempts: eligible.length,
      missingUsageAttempts: missing.length,
    },
  };
}
