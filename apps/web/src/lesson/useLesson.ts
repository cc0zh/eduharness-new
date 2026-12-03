import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  createSession,
  type Reveal,
  readStream,
  readView,
  revealAnswer,
  type Snapshot,
  sendTurn,
  stopRun,
  type Turn,
  type ViewProjection,
} from "./api";
import { applyFrame, emptyTimeline, type Timeline } from "./timeline";

const storageKey = "eduharness:desk:v1";
type Resume = { sessionId: string; timeline: Timeline };
const projectionVersion = 2;
type Connection = "syncing" | "running" | "ready" | "offline";

function restore(): Resume | undefined {
  try {
    const resume = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
    if (typeof resume?.sessionId !== "string") return;
    // Old snapshots mixed board updates with teacher speech. Replay the same
    // lesson instead of attempting to split their already-concatenated text.
    if (resume.version !== projectionVersion)
      return { sessionId: resume.sessionId, timeline: emptyTimeline };
    if (
      Number.isSafeInteger(resume.timeline?.cursor) &&
      Array.isArray(resume.timeline.entries) &&
      Array.isArray(resume.timeline.questions)
    )
      return resume;
  } catch {
    // Storage is optional; the server can replay the entire lesson from 0.
  }
}

function remember(resume: Resume) {
  try {
    // Write cursor and its projection together. Never persist drafts or reveal payloads.
    sessionStorage.setItem(storageKey, JSON.stringify({ ...resume, version: projectionVersion }));
  } catch {
    // A quota error leaves the previous snapshot and cursor consistent.
  }
}

function describe(error: unknown) {
  return error instanceof ApiError ? error.message : "课堂连接中断，已收到的记录仍在。";
}

export function useLesson() {
  const [saved] = useState(restore);
  const current = useRef(saved);
  const stream = useRef<AbortController>(undefined);
  const command = useRef(false);
  const stopping = useRef(false);
  const [timeline, setTimeline] = useState(saved?.timeline ?? emptyTimeline);
  const [view, setView] = useState<ViewProjection>();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [connection, setConnection] = useState<Connection>(saved ? "syncing" : "ready");
  const [sending, setSending] = useState(false);
  const [stopRequested, setStopRequested] = useState(false);
  const [error, setError] = useState("");
  const [missing, setMissing] = useState(false);

  const connect = useCallback(async (resume: Resume, admitted = false) => {
    stream.current?.abort();
    const controller = new AbortController();
    stream.current = controller;
    const { signal } = controller;
    const { sessionId } = resume;
    let latest = resume.timeline;
    let target: string | null | undefined;
    let refreshProjection = false;
    const commit = (next: Timeline) => {
      latest = next;
      current.current = { sessionId, timeline: latest };
      remember(current.current);
      setTimeline(latest);
    };
    const refreshView = async () => {
      const projection = await readView(sessionId, signal);
      if (!signal.aborted) setView(projection);
    };

    setConnection(admitted ? "running" : "syncing");
    setSnapshot(undefined);
    setMissing(false);
    try {
      // A stale cursor can only be repaired by rebuilding the matched projection.
      for (;;) {
        try {
          for await (const item of readStream(sessionId, latest.cursor, signal)) {
            if (signal.aborted) return;
            if (item.type === "connected") {
              target = item.runId;
              if (target === null) break; // A brand-new session has no run to wait for.
              if (latest.run?.id === target && latest.run.status === "running")
                setConnection("running");
            } else if (item.type === "assistant_snapshot") {
              if (item.snapshot.runId === target) setSnapshot(item.snapshot);
            } else {
              const { frame } = item;
              commit(applyFrame(latest, frame));
              if (frame.type === "message")
                setSnapshot((draft) => (draft?.messageId === frame.messageId ? undefined : draft));
              if (frame.runId !== target) continue;
              if (frame.type === "run_start") setConnection("running");
              if (
                frame.type === "tool_end" &&
                !frame.isError &&
                (frame.toolName === "update_board" || frame.toolName === "transition_phase")
              )
                refreshProjection = true;
              // Tool batches are committed together; refresh once at the next message boundary
              // or at EOF. The projection never drives the event cursor.
              if (refreshProjection && frame.type === "message") {
                refreshProjection = false;
                await refreshView();
              }
            }
          }
          break;
        } catch (cause) {
          if (!(cause instanceof ApiError) || cause.status !== 400 || !latest.cursor) throw cause;
          commit(emptyTimeline);
        }
      }
      if (signal.aborted) return;
      if (
        target === undefined ||
        (target !== null && (latest.run?.id !== target || latest.run.status === "running"))
      )
        throw new Error("Stream ended before the target run reached a terminal event");
      await refreshView();
      if (signal.aborted) return;
      setSnapshot(undefined);
      setConnection("ready");
      if (latest.run?.status === "run_error")
        setError("本轮未完成。可以重试，已发布的记录会保留。");
    } catch (cause) {
      if (signal.aborted) return;
      setError(describe(cause));
      setMissing(cause instanceof ApiError && cause.status === 404);
      setSnapshot(undefined);
      setConnection("offline");
    } finally {
      if (!signal.aborted) {
        stopping.current = false;
        setStopRequested(false);
      }
    }
  }, []);

  useEffect(() => {
    if (saved) void connect(saved);
    return () => stream.current?.abort();
  }, [saved, connect]);

  const reconnect = () => {
    setError("");
    if (current.current) void connect(current.current);
  };

  async function mutate<T>(work: () => Promise<T>) {
    if (command.current || connection !== "ready") return;
    command.current = true;
    setSending(true);
    setError("");
    try {
      return await work();
    } catch (cause) {
      setError(describe(cause));
      // An ambiguous POST may already have been admitted; reconcile rather than resending it.
      if (current.current) void connect(current.current);
    } finally {
      command.current = false;
      setSending(false);
    }
  }

  const submit = (turn: Turn) =>
    mutate(async () => {
      let resume = current.current;
      if (!resume) {
        const { sessionId } = await createSession();
        resume = { sessionId, timeline: emptyTimeline };
        current.current = resume;
        remember(resume);
      }
      await sendTurn(resume.sessionId, turn);
      void connect(resume, true);
      return true;
    });

  const reveal = (toolCallId: string) =>
    mutate<Reveal>(async () => {
      const resume = current.current;
      const eligible = view?.canReveal && view.pendingQuestion?.toolCallId === toolCallId;
      const alreadyRevealed = view?.retryQueue.some((item) => item.toolCallId === toolCallId);
      if (!resume || (!eligible && !alreadyRevealed)) throw new Error("Stale question");
      const solution = await revealAnswer(resume.sessionId, toolCallId);
      void connect(resume);
      return solution;
    });

  const stop = async () => {
    if (stopping.current || connection !== "running" || !current.current) return;
    stopping.current = true;
    setStopRequested(true);
    const resume = current.current;
    try {
      await stopRun(resume.sessionId);
      // The button stays pending until the server emits the terminal event.
    } catch (cause) {
      setError(describe(cause));
      if (current.current?.sessionId === resume.sessionId) void connect(current.current);
    }
  };

  const resetMissing = () => {
    if (!missing) return;
    stream.current?.abort();
    current.current = undefined;
    try {
      sessionStorage.removeItem(storageKey);
    } catch {
      // Storage may be disabled.
    }
    setView(undefined);
    setTimeline(emptyTimeline);
    setError("");
    setMissing(false);
    setConnection("ready");
  };

  return {
    timeline,
    view,
    snapshot,
    connection,
    sending,
    stopRequested,
    error,
    missing,
    reconnect,
    resetMissing,
    submit,
    reveal,
    stop,
  };
}
