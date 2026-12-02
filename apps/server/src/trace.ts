import { DatabaseSync } from "node:sqlite";

function trace(filename: string, sessionId: string) {
  const database = new DatabaseSync(filename, { readOnly: true });
  try {
    database.exec("BEGIN");
    if (!database.prepare("SELECT 1 FROM sessions WHERE session_id = ?").get(sessionId)) {
      console.log("session: unknown");
      console.log("L1 static_prefix: unknown");
      console.log("L1 rt_cache_hit_rate: unknown");
      return;
    }
    // Explicit allowlists for all three sources. Native transcript text, tool data,
    // error detail and unrecognized telemetry fields never enter the trace output.
    const messages = database
      .prepare(`SELECT seq, run_id AS runId, message_id AS messageId,
      created_at AS timestamp, role, json_extract(native_json, '$.stopReason') AS stopReason
      FROM messages WHERE session_id = ?`)
      .all(sessionId)
      .map((row) => ({ kind: "message", ...row }));
    const events = database
      .prepare(`SELECT seq, run_id AS runId, created_at AS timestamp,
      json_extract(payload_json, '$.type') AS event,
      json_extract(payload_json, '$.reason') AS reason,
      json_extract(payload_json, '$.toolCallId') AS toolCallId,
      json_extract(payload_json, '$.toolName') AS toolName,
      json_extract(payload_json, '$.isError') AS isError
      FROM run_telemetry WHERE session_id = ? AND seq IS NOT NULL`)
      .all(sessionId)
      .map((row) => ({ kind: "run_event", ...row }));
    const requests = database
      .prepare(`SELECT seq, request_id AS requestId, session_id AS sessionId,
      run_id AS runId, round, provider, model, api, started_at AS startedAt, ended_at AS endedAt,
      outcome, http_status AS httpStatus, provider_request_id AS providerRequestId,
      stop_reason AS stopReason, retry_index AS retryIndex, system_prefix_hash AS systemPrefixHash,
      tools_hash AS toolsHash, request_hash AS requestHash, input_tokens AS inputTokens,
      output_tokens AS outputTokens, cache_read_tokens AS cacheReadTokens,
      cache_write_tokens AS cacheWriteTokens, usage_source AS usageSource
      FROM model_requests WHERE session_id = ?`)
      .all(sessionId);
    const timeline = [
      ...messages,
      ...events,
      ...requests.map((row) => ({ kind: "model_request", ...row })),
    ];
    timeline.sort(
      (left, right) => Number(Reflect.get(left, "seq")) - Number(Reflect.get(right, "seq")),
    );
    for (const row of timeline)
      console.log(JSON.stringify(row, (_key, value) => value ?? "unknown"));

    const first = requests[0];
    const prefixes =
      requests.length === 0 || requests.some((row) => !row.systemPrefixHash || !row.toolsHash)
        ? "unknown"
        : requests.every(
              (row) =>
                row.systemPrefixHash === first.systemPrefixHash &&
                row.toolsHash === first.toolsHash,
            )
          ? "PASS"
          : "FAIL";
    console.log(`L1 static_prefix: ${prefixes}`);

    const eligible = requests.filter((row) => Number(row.round) >= 2);
    if (
      eligible.some(
        (row) =>
          row.usageSource === "missing" ||
          row.inputTokens === null ||
          row.cacheReadTokens === null ||
          row.cacheWriteTokens === null ||
          row.outputTokens === null,
      )
    ) {
      console.log("L1 rt_cache_hit_rate: incomplete");
    } else {
      let reads = 0;
      let input = 0;
      for (const row of eligible) {
        reads += Number(row.cacheReadTokens);
        input +=
          Number(row.inputTokens) + Number(row.cacheReadTokens) + Number(row.cacheWriteTokens);
      }
      const rate = input ? reads / input : undefined;
      console.log(
        `L1 rt_cache_hit_rate: ${rate === undefined ? "unknown" : `${(rate * 100).toFixed(2)}% ${rate >= 0.8 ? "PASS" : "FAIL"}`}`,
      );
    }
  } finally {
    database.close();
  }
}

const [sessionId, ...extra] = process.argv.slice(2);
if (!sessionId || extra.length > 0) {
  console.error("Usage: pnpm trace <sessionId> (reads DB_PATH or data.sqlite)");
  process.exitCode = 1;
} else {
  try {
    trace(process.env.DB_PATH ?? "data.sqlite", sessionId);
  } catch {
    console.error("Unable to read trace database. Check DB_PATH and the server schema version.");
    process.exitCode = 1;
  }
}
