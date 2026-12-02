import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
  type Api,
  type AssistantMessage,
  getCurrentTools,
  type Message,
  type Model,
  type Usage,
} from "@earendil-works/pi-ai";

// No payload object or response header map crosses into SQLite or the trace CLI.
const excludedFields = new Set([
  "authorization",
  "apikey",
  "key",
  "token",
  "secret",
  "committedkey",
]);

function hashJson(value: unknown): string {
  function canonical(node: unknown): unknown {
    if (Array.isArray(node)) return node.map(canonical);
    if (node && typeof node === "object") {
      return Object.fromEntries(
        Object.keys(node)
          .sort()
          .flatMap((key) => {
            const normalized = key.toLowerCase().replaceAll("_", "").replaceAll("-", "");
            return excludedFields.has(normalized) ? [] : [[key, canonical(Reflect.get(node, key))]];
          }),
      );
    }
    return node;
  }
  return createHash("sha256")
    .update(JSON.stringify(canonical(value)) ?? "null")
    .digest("hex");
}

function usageCounters(usage?: Usage) {
  if (!usage) return [null, null, null, null, "missing"] as const;
  const counters = [usage.input, usage.output, usage.cacheRead, usage.cacheWrite] as const;
  // pi initializes usage to zeros even if no usage was reported. Do not claim billing evidence from that placeholder.
  if (
    !counters.every((value) => Number.isSafeInteger(value) && value >= 0) ||
    !counters.some((value) => value > 0)
  ) {
    return [null, null, null, null, "missing"] as const;
  }
  return [...counters, "provider"] as const;
}

function hashableMessage(message: Message) {
  const { role, content } = message;
  if (message.role === "assistant") {
    return {
      role,
      stopReason: message.stopReason,
      content: message.content.map((block) =>
        block.type === "toolCall"
          ? { type: block.type, id: block.id, name: block.name, arguments: block.arguments }
          : block,
      ),
    };
  }
  if (message.role === "toolResult") return { role, content, toolCallId: message.toolCallId };
  return { role, content };
}

type Attempt = {
  id: string;
  seq: number;
  startedAt: number;
  endedAt?: number;
  requestHash: string | null;
  httpStatus?: number;
  providerRequestId?: string;
  observedResponse?: boolean;
};

export function observeRequests(options: {
  database: DatabaseSync;
  sessionId: string;
  runId: string;
  round: number;
  systemPrefix: string;
  nextSeq(): number;
  enqueue(write: () => void): void;
  streamFn: StreamFn;
}) {
  let close: ((message?: AssistantMessage, aborted?: boolean) => void) | undefined;
  const systemPrefixHash = hashJson(options.systemPrefix);
  const insert = options.database.prepare(`INSERT INTO model_requests
    (request_id, session_id, run_id, round, seq, provider, model, api, started_at, ended_at,
     outcome, http_status, provider_request_id, stop_reason, retry_index, system_prefix_hash,
     tools_hash, request_hash, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
     usage_source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  const stream: StreamFn = (requestedModel, context, streamOptions) => {
    let model: Model<Api> = requestedModel;
    const toolsHash = hashJson(getCurrentTools(context.messages));
    let requestHash: string | null = null;
    let preparedAt: number | undefined;
    const attempts: Attempt[] = [];
    const firstSeq = options.nextSeq();
    const start = (startedAt: number): Attempt => {
      const attempt = {
        id: randomUUID(),
        seq: attempts.length ? options.nextSeq() : firstSeq,
        startedAt,
        requestHash,
      };
      attempts.push(attempt);
      return attempt;
    };

    const dispatch = streamOptions?.fetch ?? globalThis.fetch;
    close = (message, aborted) => {
      if (
        attempts.length === 0 &&
        message &&
        (message.responseId || (message.stopReason !== "error" && message.stopReason !== "aborted"))
      ) {
        // A completed stream also proves dispatch when a transport does not expose HTTP responses.
        start(preparedAt ?? message.timestamp);
      }
      attempts.forEach((attempt, retryIndex) => {
        const last = retryIndex === attempts.length - 1;
        const stopReason = last ? message?.stopReason : undefined;
        const outcome = !last
          ? "error"
          : aborted || stopReason === "aborted"
            ? "aborted"
            : !stopReason || stopReason === "error"
              ? "error"
              : "ok";
        const endedAt = last ? Date.now() : (attempt.endedAt ?? Date.now());
        const usage = usageCounters(last ? message?.usage : undefined);
        options.enqueue(() =>
          insert.run(
            attempt.id,
            options.sessionId,
            options.runId,
            options.round,
            attempt.seq,
            model.provider,
            model.id,
            model.api,
            attempt.startedAt,
            endedAt,
            outcome,
            attempt.httpStatus ?? null,
            attempt.providerRequestId ?? null,
            stopReason ?? null,
            retryIndex,
            systemPrefixHash,
            toolsHash,
            attempt.requestHash,
            ...usage,
          ),
        );
      });
    };

    return options.streamFn(requestedModel, context, {
      ...streamOptions,
      onPayload: (_payload, resolvedModel) => {
        model = resolvedModel;
        preparedAt = Date.now();
        // Fingerprint the canonical pi request, where tool arguments are still a JSON
        // object. Provider serializers can bury private keys inside opaque strings.
        try {
          requestHash = hashJson({
            provider: model.provider,
            model: model.id,
            api: model.api,
            toolsHash,
            reasoning: streamOptions?.reasoning,
            messages: context.messages.map(hashableMessage),
          });
        } catch {
          requestHash = null;
        }
      },
      // pi's payload hook may run only once for SDK retries. Count each dispatch without
      // interpreting the URL, headers, body, retry policy or provider protocol.
      fetch: async (input, init) => {
        if (streamOptions?.signal?.aborted || init?.signal?.aborted) return dispatch(input, init);
        const attempt = start(Date.now());
        try {
          const response = await dispatch(input, init);
          attempt.httpStatus = response.status;
          return response;
        } finally {
          attempt.endedAt = Date.now();
        }
      },
      onResponse: (response) => {
        const dispatched = attempts.at(-1);
        const attempt =
          dispatched && !dispatched.observedResponse && dispatched.httpStatus === response.status
            ? dispatched
            : start(preparedAt ?? Date.now());
        attempt.observedResponse = true;
        attempt.httpStatus = response.status;
        attempt.providerRequestId =
          response.headers["x-request-id"] ?? response.headers["request-id"];
        attempt.endedAt ??= Date.now();
        preparedAt = undefined;
      },
    });
  };

  return {
    stream,
    finish(message?: AssistantMessage, aborted?: boolean) {
      close?.(message, aborted);
      close = undefined;
    },
  };
}
