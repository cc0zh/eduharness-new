import { DatabaseSync } from "node:sqlite";
import { cacheEvidence, modelRequests } from "./cache-evidence.ts";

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
    const requests = modelRequests(database, sessionId);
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

    const cache = cacheEvidence(requests);
    const prefixes =
      cache.prefixUnchanged === null ? "unknown" : cache.prefixUnchanged ? "PASS" : "FAIL";
    console.log(`L1 static_prefix: ${prefixes}`);

    const rate = cache.rt_cache_hit_rate;
    console.log(
      `L1 rt_cache_hit_rate: ${typeof rate === "number" ? `${(rate * 100).toFixed(2)}% ${cache.status.toUpperCase()}` : rate}`,
    );
    console.log(`L1 cache_evidence: ${JSON.stringify(cache)}`);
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
