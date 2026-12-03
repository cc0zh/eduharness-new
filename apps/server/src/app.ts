import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { projectEvalTranscript, projectView } from "../../../packages/core/src/index.js";
import type { ServerRuntime } from "./agent-runtime.js";
import { questionProjection, revealAnswer } from "./reveal.js";
import { Runs, type Turn } from "./runs.js";
import { isTerminal, SessionStore } from "./session-store.js";

export const app = new Hono().get("/health", (context) => context.json({ status: "ok" }));

export function createApp(database: DatabaseSync, runtime?: ServerRuntime) {
  const store = new SessionStore(database);
  store.recoverInterruptedRuns();
  const runs = new Runs(store, runtime);

  return new Hono()
    .route("/", app)
    .post("/api/sessions", async (context) => {
      const body = await parseObject(context.req.raw, true);
      const arm = body?.arm === undefined ? "S" : body.arm;
      if (!body || (arm !== "S" && arm !== "B" && arm !== "C")) {
        return context.json({ error: "invalid_session" }, 400);
      }
      return context.json({ sessionId: store.create(arm) }, 201);
    })
    .post("/api/sessions/:id/turns", async (context) => {
      const body = await parseObject(context.req.raw);
      const turn = parseTurn(body);
      const { body: response, code } = runs.accept(context.req.param("id"), turn);
      return context.json(response, code);
    })
    .post("/api/sessions/:id/abort", (context) => {
      const id = context.req.param("id");
      if (!store.session(id)) return context.json({ error: "session_not_found" }, 404);
      const run = runs.abort(id);
      return run ? context.json(run, 202) : context.json({ error: "no_active_run" }, 409);
    })
    .post("/api/sessions/:id/reveal", async (context) => {
      const id = context.req.param("id");
      const body = await parseObject(context.req.raw);
      if (typeof body?.toolCallId !== "string" || !body.toolCallId.trim())
        return context.json({ error: "invalid_question" }, 400);
      const { code, body: response } = revealAnswer(
        store,
        id,
        body.toolCallId,
        !!runs.activeId(id),
      );
      context.header("Cache-Control", "no-store");
      return context.json(response, code);
    })
    .get("/api/sessions/:id/view", (context) => {
      const id = context.req.param("id");
      const session = store.session(id);
      if (!session) return context.json({ error: "session_not_found" }, 404);
      return context.json(
        projectView(session, store.messages(id), session.arm, questionProjection(store, session)),
      );
    })
    .get("/api/sessions/:id/eval-transcript", (context) => {
      const id = context.req.param("id");
      const session = store.session(id);
      if (!session) return context.json({ error: "session_not_found" }, 404);
      return context.json(projectEvalTranscript(store.messages(id), session.arm));
    })
    .get("/api/sessions/:id/stream", (context) => {
      const id = context.req.param("id");
      if (!store.session(id)) return context.json({ error: "session_not_found" }, 404);
      const raw = context.req.query("afterSeq") ?? "0";
      const afterSeq = Number(raw);
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(afterSeq) || afterSeq > store.lastSeq(id)) {
        return context.json({ error: "invalid_after_seq" }, 400);
      }
      const latest = store.latestRun(id);
      const target = runs.activeId(id) ?? latest?.runId;

      return streamSSE(context, async (stream) => {
        let revision = 0;
        let resolveWait: (() => void) | undefined;
        const wake = () => {
          revision++;
          resolveWait?.();
        };
        const unsubscribe = runs.subscribe(id, wake);
        const detach = () => {
          unsubscribe();
          wake();
        };
        stream.onAbort(detach);
        const signal = context.req.raw.signal;
        const onAbort = () => stream.abort();
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();

        try {
          await stream.writeSSE({
            event: "connected",
            data: JSON.stringify({ sessionId: id, runId: target ?? null }),
          });
          let cursor = afterSeq;
          let ended =
            !!latest && isTerminal(latest.type) && latest.runId === target && latest.seq <= cursor;
          let lastSnapshot: string | undefined;
          let lastTool: string | undefined;
          while (!stream.aborted) {
            const seen = revision;
            const events = store.replay(id, cursor);
            for (const event of events) {
              if (stream.aborted) return;
              if (ended && event.type !== "answer_revealed") return;
              await stream.writeSSE({
                id: String(event.seq),
                event: event.type,
                data: JSON.stringify({ ...event.payload, seq: event.seq, runId: event.runId }),
              });
              cursor = event.seq;
              if (isTerminal(event.type) && (!target || event.runId === target)) ended = true;
            }
            if (events.length) continue;
            if (ended) return;

            const snapshot = runs.snapshot(id);
            if (snapshot && (!target || snapshot.runId === target)) {
              const data = JSON.stringify(snapshot);
              if (data !== lastSnapshot) {
                // Volatile full-slot replacement. Only durable rows advance the SSE cursor.
                await stream.writeSSE({ event: "assistant_snapshot", data });
                lastSnapshot = data;
              }
            }
            const runningTool = runs.runningTool(id);
            if (
              runningTool &&
              runningTool.runId === target &&
              runningTool.toolCallId !== lastTool
            ) {
              // Volatile execution notice, not the later durable tool_start replay.
              await stream.writeSSE({ event: "tool_running", data: JSON.stringify(runningTool) });
              lastTool = runningTool.toolCallId;
            }
            if (revision !== seen || stream.aborted) continue;
            await new Promise<void>((resolve) => {
              resolveWait = resolve;
            });
            resolveWait = undefined;
          }
        } finally {
          signal.removeEventListener("abort", onAbort);
          unsubscribe();
        }
      });
    });
}

async function parseObject(
  request: Request,
  emptyAllowed = false,
): Promise<Record<string, unknown> | undefined> {
  try {
    const text = await request.text();
    const value: unknown = emptyAllowed && !text.trim() ? {} : JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch {
    // Malformed JSON is a request error, not an agent failure.
  }
}

function parseTurn(body?: Record<string, unknown>): Turn | undefined {
  if (!body) return;
  if (body.kind === "help" && typeof body.toolCallId === "string" && body.toolCallId)
    return { kind: "help", toolCallId: body.toolCallId };
  if (
    (body.kind === "message" || body.kind === undefined) &&
    typeof body.text === "string" &&
    body.text.trim()
  ) {
    return { kind: "message", text: body.text };
  }
  if (
    body.kind === "tool_answer" &&
    typeof body.toolCallId === "string" &&
    body.toolCallId &&
    typeof body.answer === "string" &&
    typeof body.thinking === "string" &&
    typeof body.confidence === "number" &&
    Number.isFinite(body.confidence) &&
    (body.submissionId === undefined ||
      (typeof body.submissionId === "string" && /^[\w-]{1,128}$/u.test(body.submissionId)))
  ) {
    return {
      kind: body.kind,
      toolCallId: body.toolCallId,
      answer: body.answer,
      thinking: body.thinking,
      confidence: body.confidence,
      submissionId: body.submissionId,
    };
  }
}
