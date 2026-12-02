import type { DatabaseSync } from "node:sqlite";

export function modelRequests(db: DatabaseSync, sessionId: string) {
  return db
    .prepare(`SELECT seq, request_id AS requestId, session_id AS sessionId,
    run_id AS runId, round, provider, model, api, started_at AS startedAt, ended_at AS endedAt,
    outcome, http_status AS httpStatus, provider_request_id AS providerRequestId,
    stop_reason AS stopReason, retry_index AS retryIndex, system_prefix_hash AS systemPrefixHash,
    tools_hash AS toolsHash, request_hash AS requestHash, input_tokens AS inputTokens,
    output_tokens AS outputTokens, cache_read_tokens AS cacheReadTokens,
    cache_write_tokens AS cacheWriteTokens, usage_source AS usageSource,
    (outcome = 'aborted' AND EXISTS (
      SELECT 1 FROM run_telemetry AS e
      WHERE e.session_id = r.session_id AND e.run_id = r.run_id
        AND json_extract(e.payload_json, '$.type') = 'run_abort_requested'
        AND json_extract(e.payload_json, '$.injected') = 1 AND r.seq < e.seq
    )) AS injectedAbort FROM model_requests AS r WHERE session_id = ? ORDER BY seq`)
    .all(sessionId);
}

export function cacheEvidence(rows: ReturnType<typeof modelRequests>) {
  const first = rows[0];
  const prefixUnchanged =
    first?.systemPrefixHash && first.toolsHash
      ? rows.every(
          (row) =>
            row.systemPrefixHash === first.systemPrefixHash && row.toolsHash === first.toolsHash,
        )
      : null;
  const afterFirst = rows.filter((row) => Number(row.round) >= 2);
  const eligible = afterFirst.filter((row) => row.outcome !== "error" && !row.injectedAbort);
  const excluded = {
    injectedAbort: afterFirst.filter((row) => row.injectedAbort).length,
    error: afterFirst.filter((row) => row.outcome === "error").length,
  };
  // Exclusions change the denominator, not our ability to account for a non-injected request.
  const missing = afterFirst.filter(
    (row) =>
      !row.injectedAbort &&
      (row.usageSource !== "provider" ||
        [row.inputTokens, row.outputTokens, row.cacheReadTokens, row.cacheWriteTokens].includes(
          null,
        )),
  );
  const denominatorTokens = eligible.reduce(
    (sum, row) =>
      sum + Number(row.inputTokens) + Number(row.cacheReadTokens) + Number(row.cacheWriteTokens),
    0,
  );
  const cacheReadTokens = eligible.reduce((sum, row) => sum + Number(row.cacheReadTokens), 0);
  const rate = !missing.length && denominatorTokens ? cacheReadTokens / denominatorTokens : null;
  return {
    status:
      prefixUnchanged === false || (rate !== null && rate < 0.8)
        ? ("fail" as const)
        : prefixUnchanged && rate !== null
          ? ("pass" as const)
          : ("incomplete" as const),
    prefixUnchanged,
    rt_cache_hit_rate: rate ?? "incomplete",
    eligibleAttempts: eligible.length,
    excludedAttempts: { ...excluded, total: excluded.injectedAbort + excluded.error },
    missingUsageAttempts: missing.length,
    denominatorTokens,
    cacheReadTokens,
  };
}
