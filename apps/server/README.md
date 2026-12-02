# Server runtime

`createApp(database, { teacher, model, streamFn })` accepts a structural `TeacherConfig` and a pi stream function. The standalone server exposes persistence and read routes; `/turns` returns 503 until a model and teacher are wired in. No provider is contacted by this PR.

The static system prompt and tool declarations are never rewritten. `prepareRequest` appends lesson state as request-only context at the end, not as a second system message (pi may fold system messages into the static prompt). If the host supplies a structured `judgeAnswer` callback, its boolean result advances core's answer-and-judge loop. The server does not infer correctness from learner or model prose.

- `POST /api/sessions` accepts an empty body or `{"arm":"S"}` (`S`, `B`, `C`); returns `{sessionId}`.
- `POST /api/sessions/:id/turns` accepts `{"kind":"message","text":"..."}` or `{"kind":"tool_answer","toolCallId":"...","answer":"...","thinking":"...","confidence":0.5}`. A 202 means SQLite accepted the learner input. A concurrent turn gets 409 and the live run ID.
- `GET /api/sessions/:id/stream?afterSeq=N` starts with `connected`. Each durable `message` or run event has a numeric SSE ID. `assistant_snapshot` has no ID: replace that `messageId` slot with the full `text`, then replace it again when its durable `message` arrives. The final assistant frame also includes any visible `toolPrompts`. On reconnect, send the last durable ID, not a snapshot revision. A stream closes at the target run's terminal event; earlier runs' terminal events may occur in replay.
- `POST /api/sessions/:id/abort` requests cancellation. `run_aborted` confirms settlement. Closing the stream does not send this request or stop the run.
- `GET /api/sessions/:id/view` and `GET /api/sessions/:id/eval-transcript` expose the respective core projections.

From the workspace root, `pnpm trace <sessionId>` reads `DB_PATH` (default `data.sqlite`) without writing to it. It prints a sequence-ordered metadata timeline, then L1 static-prefix and `rt_cache_hit_rate` verdicts. Request rows are appended when the call settles. `requestHash` fingerprints the redacted pi transcript and tool definitions at `onPayload`, not the raw provider serialization. Missing round-two-or-later usage, including retry attempts without counters, makes the rate `incomplete`. All-zero pi usage is treated as missing because the same zeros initialize responses with no usage. Native teaching history can contain private lesson data; the trace CLI never prints message bodies, payloads, header maps, or tool arguments.
