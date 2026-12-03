import { EventSourceParserStream } from "eventsource-parser/stream";
import type { ViewProjection } from "../../../../packages/core/src/projections/to-view.js";
import type { DurableFrame } from "./timeline";

export type { ViewProjection };

export type Turn =
  | { kind: "message"; text: string }
  | { kind: "help"; toolCallId: string }
  | {
      kind: "tool_answer";
      toolCallId: string;
      answer: string;
      thinking: string;
      confidence: number;
      submissionId: string;
    };

export type Reveal = { toolCallId: string; answer: string; revealedAt: number };
export type Snapshot = { runId: string; messageId: string; text: string };

const root = "/api/sessions";
const path = (id: string, suffix: string) => `${root}/${encodeURIComponent(id)}/${suffix}`;

const errors: Record<string, string> = {
  active_run: "老师还在处理这一轮，请稍等。",
  answer_not_revealable: "这道题还不能查看解析，请以最新课堂状态为准。",
  no_active_run: "这一轮已经结束。",
  no_pending_question: "当前没有等待作答的题目。",
  pending_answer_mismatch: "题目状态已变化，请以最新题目为准。",
  runtime_not_configured: "服务端还没有配置老师，课堂记录已保留。",
  session_completed: "本课已结束，仍可查看白板与复盘。",
  session_not_found: "找不到这节课。若已重启本地演示，可开始新课。",
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    code: string,
  ) {
    super(Object.hasOwn(errors, code) ? errors[code] : "课堂请求未完成，请重试。");
  }
}

async function expectOk(response: Response) {
  if (response.ok) return response;
  const body = await response.json().catch(() => ({}));
  throw new ApiError(response.status, body.error);
}

async function post<T>(url: string, body?: Turn | { toolCallId: string }): Promise<T> {
  const response = await expectOk(
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    }),
  );
  return response.json();
}

export const createSession = () => post<{ sessionId: string }>(root);
export const sendTurn = (id: string, turn: Turn) =>
  post<{ runId: string; acceptedSeq: number }>(path(id, "turns"), turn);
export const stopRun = (id: string) => post(path(id, "abort"));
export const revealAnswer = (id: string, toolCallId: string) =>
  post<Reveal>(path(id, "reveal"), { toolCallId });

export async function readView(id: string, signal: AbortSignal): Promise<ViewProjection> {
  return (await expectOk(await fetch(path(id, "view"), { cache: "no-store", signal }))).json();
}

type Frame =
  | { type: "connected"; runId: string | null }
  | { type: "assistant_snapshot"; snapshot: Snapshot }
  | { type: "durable"; frame: DurableFrame };

export async function* readStream(id: string, afterSeq: number, signal: AbortSignal) {
  const response = await expectOk(
    await fetch(`${path(id, "stream")}?afterSeq=${afterSeq}`, {
      cache: "no-store",
      signal,
    }),
  );
  if (!response.body) throw new Error("Missing event stream");
  const reader = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream())
    .getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      const data = JSON.parse(value.data);
      let event: Frame | undefined;
      if (value.event === "connected") event = { type: "connected", runId: data.runId };
      else if (value.event === "assistant_snapshot")
        event = { type: "assistant_snapshot", snapshot: data };
      else if (value.id && Number(value.id) === data.seq && Number.isSafeInteger(data.seq))
        event = { type: "durable", frame: { ...data, type: value.event } };
      if (event) yield event;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
