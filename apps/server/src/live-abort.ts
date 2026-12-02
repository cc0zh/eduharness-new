import type { ServerRuntime } from "./agent-runtime.js";
import { modelRequests } from "./cache-evidence.js";
import { openDatabase } from "./database.js";
import { diagnostic, sse, startLoopback } from "./live-http.js";
import { isTerminal, type Terminal } from "./session-store.js";

// Fresh sessions, identical prefix/tools/user message, and interleaved sample groups.
const PROMPT =
  "Output a plain text list of 150 lines. Each line must contain its line number followed by the exact sentence The silver boat crosses the quiet lake. Begin at 1 and end at 150. Do not summarize or abbreviate.";
const FOLLOW_UP = "Reply with just the word ready.";
const SIZE = 5;

type Sample = {
  group: "control" | "abort";
  index: number;
  sessionId?: string;
  runId?: string;
  elapsedMs: number | null;
  characters: number;
  terminal?: Terminal;
  requestHash?: string;
  abortHttpStatus?: number;
  charactersAtAbort?: number;
  modelCallsAfterAbort?: number;
  toolCallsAfterAbort?: number;
  nextTurnHttpStatus?: number;
  nextProviderHttpStatuses?: (number | null)[];
  nextTerminal?: Terminal;
  error?: string;
};

export async function abortExperiment(
  filename: string,
  runtime: ServerRuntime,
  budgetStopped: () => boolean,
  safeError: (error: unknown) => string,
) {
  const db = openDatabase(filename);
  const providerErrors = new Map<string, string>();
  const server = await startLoopback(db, {
    model: runtime.model,
    streamFn: runtime.streamFn,
    abortExperiment: true,
    teacher: (arm) => ({
      ...runtime.teacher(arm),
      systemPrefix:
        "Follow the user's text formatting request. Reply directly in plain text, without using tools.",
      dynamicTail: () => "",
    }),
    onRunError: (id, error) => providerErrors.set(id, diagnostic(error)),
  });
  const samples: Sample[] = [];

  async function run(sample: Sample) {
    const sessionId = await server.create();
    sample.sessionId = sessionId;
    const { admit, request } = server.session(sessionId);
    const admission = await admit({ kind: "message", text: PROMPT });
    const { runId, startedAt } = admission;
    if (!runId || admission.status !== 202)
      throw new Error(`Abort sample /turns HTTP ${admission.status}`);
    sample.runId = runId;
    const slots = new Map<string, string>();
    let cursor = 0;
    for await (const { event, data, seq } of sse(await request("/stream"))) {
      if (Number.isSafeInteger(seq)) cursor = seq;
      if (data.runId !== runId) continue;
      if (
        data.messageId &&
        typeof data.text === "string" &&
        (event === "assistant_snapshot" || data.role === "assistant")
      ) {
        slots.set(data.messageId, data.text);
        sample.characters = [...slots.values()].reduce((sum, value) => sum + [...value].length, 0);
        if (
          sample.group === "abort" &&
          sample.abortHttpStatus === undefined &&
          event === "assistant_snapshot" &&
          data.text
        ) {
          sample.charactersAtAbort = sample.characters;
          const response = await request("/abort", {});
          sample.abortHttpStatus = response.status;
          await response.body?.cancel();
        }
      }
      if (isTerminal(event)) {
        sample.terminal = event;
        sample.elapsedMs = Math.round(performance.now() - startedAt);
      }
    }
    const requests = modelRequests(db, sessionId);
    sample.requestHash = requests[0]?.requestHash?.toString();
    if (sample.terminal === "run_error") sample.error = providerErrors.get(runId) ?? "run_error";
    if (sample.group !== "abort" || sample.terminal !== "run_aborted") return;

    const fence = db
      .prepare(`SELECT seq FROM run_telemetry WHERE session_id=? AND run_id=?
      AND json_extract(payload_json,'$.type')='run_abort_requested'`)
      .get(sessionId, runId);
    if (fence) {
      sample.modelCallsAfterAbort = requests.filter(
        (row) => Number(row.seq) > Number(fence.seq),
      ).length;
      sample.toolCallsAfterAbort = Number(
        db
          .prepare(`SELECT COUNT(*) AS count FROM run_telemetry
        WHERE session_id=? AND run_id=? AND seq > ? AND json_extract(payload_json,'$.type')='tool_start'`)
          .get(sessionId, runId, Number(fence.seq))?.count,
      );
    }
    if (budgetStopped()) return;
    const next = await admit({ kind: "message", text: FOLLOW_UP });
    sample.nextTurnHttpStatus = next.status;
    if (!next.runId) return;
    for await (const { event, data } of sse(await request(`/stream?afterSeq=${cursor}`))) {
      if (data.runId === next.runId && isTerminal(event)) sample.nextTerminal = event;
    }
    sample.nextProviderHttpStatuses = modelRequests(db, sessionId)
      .filter((row) => row.runId === next.runId)
      .map((row) => (row.httpStatus === null ? null : Number(row.httpStatus)));
    if (sample.nextTerminal === "run_error")
      sample.error = providerErrors.get(next.runId) ?? "follow-up run_error";
  }

  try {
    for (let index = 1; index <= SIZE && !budgetStopped(); index++) {
      for (const group of ["control", "abort"] as const) {
        if (budgetStopped()) break;
        const sample: Sample = { group, index, elapsedMs: null, characters: 0 };
        samples.push(sample);
        try {
          await run(sample);
        } catch (error) {
          sample.error = safeError(diagnostic(error));
        }
      }
    }
  } finally {
    await server.close();
    const privateKeys = db
      .prepare("SELECT committed_key FROM question_commitments")
      .all()
      .flatMap(({ committed_key }) =>
        committed_key instanceof Uint8Array ? [Buffer.from(committed_key).toString("utf8")] : [],
      );
    for (const sample of samples) {
      if (sample.error)
        sample.error = privateKeys.reduce(
          (error, key) => error.replaceAll(key, "[redacted]"),
          safeError(sample.error),
        );
    }
    db.close();
  }

  const median = (values: (number | null)[]) =>
    values.length === SIZE && values.every((n) => n !== null)
      ? values.map(Number).sort((a, b) => a - b)[Math.floor(SIZE / 2)]
      : null;
  const groups = (["control", "abort"] as const).map((group) => {
    const selected = samples.filter((sample) => sample.group === group);
    return {
      elapsedMs: median(selected.map((sample) => sample.elapsedMs)),
      characters: median(selected.map((sample) => sample.characters)),
    };
  });
  const [control, aborted] = groups;
  const ratio = (a: number | null, b: number | null) => (a !== null && b ? a / b : null);
  const elapsedRatio = ratio(aborted.elapsedMs, control.elapsedMs);
  const characterRatio = ratio(aborted.characters, control.characters);
  const requestHash = samples[0]?.requestHash;
  const fixedRequest =
    !!requestHash && samples.every((sample) => sample.requestHash === requestHash);
  const twoXx = (status?: number | null) =>
    typeof status === "number" && status >= 200 && status < 300;
  const completedControls = samples.filter(
    (s) => s.group === "control" && s.terminal === "run_end" && s.characters > 0,
  ).length;
  const completedAborts = samples.filter(
    (s) =>
      s.group === "abort" &&
      s.terminal === "run_aborted" &&
      s.charactersAtAbort &&
      twoXx(s.abortHttpStatus) &&
      s.modelCallsAfterAbort === 0 &&
      s.toolCallsAfterAbort === 0 &&
      twoXx(s.nextTurnHttpStatus) &&
      s.nextTerminal === "run_end" &&
      s.nextProviderHttpStatuses?.length &&
      s.nextProviderHttpStatuses.every(twoXx),
  ).length;
  const status =
    samples.length < SIZE * 2
      ? "incomplete"
      : fixedRequest &&
          completedControls === SIZE &&
          completedAborts === SIZE &&
          elapsedRatio !== null &&
          elapsedRatio < 0.5 &&
          characterRatio !== null &&
          characterRatio < 0.5
        ? "pass"
        : "fail";
  return {
    status,
    fixedRequest,
    prompt: PROMPT,
    completedControls,
    completedAborts,
    controlMedian: control,
    abortMedian: aborted,
    elapsedRatio,
    characterRatio,
    samples,
  };
}
