import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import { serve } from "@hono/node-server";
import type { ServerRuntime } from "./agent-runtime.js";
import { createApp } from "./app.js";
import type { Turn } from "./runs.js";
import type { Arm } from "./session-store.js";

export type FrameData = {
  runId?: string;
  messageId?: string;
  text?: string;
  role?: string;
  toolPrompts?: string[];
  toolName?: string;
  toolCallId?: string;
};
export type Admission = { status: number; runId?: string; startedAt: number };

export async function* sse(response: Response) {
  if (!response.ok || !response.body) throw new Error(`SSE HTTP ${response.status}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const separator = /\r?\n\r?\n/;
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (;;) {
        const match = separator.exec(buffer);
        if (!match) break;
        const lines = buffer.slice(0, match.index).split(/\r?\n/);
        buffer = buffer.slice(match.index + match[0].length);
        const event = lines
          .find((line) => line.startsWith("event:"))
          ?.slice(6)
          .trim();
        const data = lines
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        const seq = Number(lines.find((line) => line.startsWith("id:"))?.slice(3));
        if (event && data) yield { event, seq, data: JSON.parse(data) as FrameData };
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export function diagnostic(error: unknown) {
  return error instanceof Error
    ? error.message
    : typeof error === "string"
      ? error
      : "No error detail.";
}

export async function startLoopback(db: DatabaseSync, runtime: ServerRuntime) {
  const server = serve({ fetch: createApp(db, runtime).fetch, hostname: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/sessions`;
  return {
    async create(arm: Arm = "S") {
      const response = await fetch(base, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ arm }),
        signal: AbortSignal.timeout(15_000),
      });
      if (response.status !== 201) throw new Error(`Create session HTTP ${response.status}`);
      return ((await response.json()) as { sessionId: string }).sessionId;
    },
    session(id: string) {
      const request = (path: string, body?: object) =>
        fetch(`${base}/${id}${path}`, {
          method: body ? "POST" : "GET",
          headers: body ? { "content-type": "application/json" } : undefined,
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(path.startsWith("/stream") ? 90_000 : 15_000),
        });
      return {
        request,
        async admit(turn: Turn): Promise<Admission> {
          const startedAt = performance.now();
          const response = await request("/turns", turn);
          const { runId } = (await response.json()) as { runId?: string };
          return { status: response.status, runId, startedAt };
        },
      };
    },
    async close() {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      if ("closeAllConnections" in server) server.closeAllConnections();
      await closed;
    },
  };
}
