import { setTimeout as delay } from "node:timers/promises";
import {
  type Api,
  type AssistantMessage,
  createAssistantMessageEventStream,
  type Model,
  type ToolCall,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { serve } from "@hono/node-server";
import type { ServerRuntime } from "../src/agent-runtime.js";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/database.js";
import { buildTeacherConfig } from "../src/teacher/index.js";

// Like run.e2e.test.ts, only the provider stream is fake. HTTP, SQLite,
// tool execution, the answer lock, output quarantine and replay are real.
const model: Model<Api> = {
  id: "desk-demo",
  name: "Offline classroom fixture",
  api: "openai-completions",
  provider: "deepseek",
  baseUrl: "https://unused.invalid",
  input: ["text"],
  reasoning: false,
  contextWindow: 8096,
  maxTokens: 1024,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

const checkKey = "先把两次读数化成同一单位。 QA-LOCK-CHECK-42";
const transferKey = "两次读数相差 1.25 千米。 QA-LOCK-TRANSFER-73";
const call = (id: string, name: string, args: ToolCall["arguments"]): ToolCall => ({
  type: "toolCall",
  id,
  name,
  arguments: args,
});
const phase = (id: string, next: string, checkPassed?: boolean) =>
  call(
    id,
    "transition_phase",
    checkPassed === undefined ? { phase: next } : { phase: next, checkPassed },
  );
const board = (id: string, text: string) => call(id, "update_board", { text });

const unitHandout = String.raw`### 方法｜统一计量单位

**先认单位，再比较数值。** 数字看起来大，不一定代表路更长。

换算关系：\(1\,\mathrm{km}=1000\,\mathrm{m}\)

| 表示方式 | 计量单位 | 何时选用 |
| --- | --- | --- |
| 以米表示 | 米（m） | 比较操场、街区等较短距离 |
| 以千米表示 | 千米（km） | 比较地图上的较长路线 |

\[
\text{千米数}=\frac{\text{米数}}{1000}
\]

1. 给每个读数标上单位。
2. 选定一个共同单位。
3. 按题意比较或作差。`;

const practiceHandout = String.raw`### 迁移｜读地图

- 抄下两段路的读数与单位。
- 选一个共同单位，再计算相差多少。

$$
\text{路程差}=\text{较长路程}-\text{较短路程}
$$`;

function reply({ messages }: TranscriptContext): {
  text?: string;
  calls?: ToolCall[];
  hold?: boolean;
} {
  const tail = messages.at(-1);
  const last = messages.at(-2);
  const guide = tail?.role === "user" && typeof tail.content === "string" ? tail.content : "";
  const learner = messages
    .slice(0, -1)
    .reverse()
    .find((message) => message.role === "user");
  const input =
    typeof learner?.content === "string"
      ? learner.content
      : (learner?.content.flatMap((block) => (block.type === "text" ? block.text : [])).join(" ") ??
        "");

  if (guide.includes("第 1 级提示"))
    return { text: "方向提示：先别相减，圈出两个读数各自的单位。哪一个需要换算？" };
  if (guide.includes("第 2 级提示"))
    return { text: "半步提示：可以先把 750 米写成 0.75 千米。接下来的减法留给你。" };
  if (last?.role === "toolResult") {
    if (last.toolCallId === "unit-plan")
      return {
        text: "我们分两步：先学会统一单位，再把同样的方法用到地图里。准备好就说「开始讲解」。",
      };
    if (last.toolCallId === "unit-check-passed")
      return {
        text: "你找到了关键：单位相同时，数字的大小才有可比性。来做一道迁移练习。",
        calls: [
          board("practice-board", practiceHandout),
          call("map-problem", "pose_problem", {
            nodeId: "units",
            transferContext: "地图上两段路分别长 2 千米和 750 米。它们相差多少千米？",
            rubric: "统一单位后求差。",
            committedKey: transferKey,
            answerPoints: ["QA-LOCK-TRANSFER-73"],
          }),
        ],
      };
    if (last.toolCallId === "map-passed")
      return {
        text: "本课小结：先统一计量单位，再做加减。你可以在「本课复盘」回看提示台阶与重做队列。",
      };
    if (last.toolCallId === "map-missed")
      return { text: "还差一点。检查一下单位是否写成题目所要求的千米。" };
  }
  if (input.includes("慢一点")) return { hold: true, text: "这段延迟回复用于演示停止。" };
  if (guide.includes("phase: probe")) {
    if (!input.includes("知道"))
      return {
        text: "先做个小诊断：你认识「米」和「千米」吗？看到不同单位的两段路，你会怎样比较？",
      };
    return {
      calls: [
        phase("to-plan", "plan"),
        call("unit-plan", "plan_init", {
          nodes: [{ nodeId: "units", objective: "统一单位后比较两段长度", core: true }],
          edges: [],
        }),
      ],
    };
  }
  if (guide.includes("phase: plan"))
    return {
      text: "同一个数配上不同的单位，代表的长度就不同。把两个读数都写成米，或都写成千米，再比较它们。",
      calls: [
        phase("to-teach", "teach"),
        board("unit-board", unitHandout),
        call("unit-check", "ask_check", {
          nodeId: "units",
          questionType: "retrieval",
          stem: "两个读数的单位不同时，比较之前应该先做什么？",
          committedKey: checkKey,
          misconceptionTargets: [],
          answerPoints: ["QA-LOCK-CHECK-42"],
        }),
      ],
    };
  if (guide.includes("phase: teach")) {
    if (input.includes("统一") || input.includes("相同"))
      return { calls: [phase("unit-check-passed", "practice", true)] };
    // Deliberately unsafe mock candidate. The real runtime must quarantine it
    // but retain the structured wrong verdict for the bound answer.
    return { text: checkKey, calls: [phase("unit-check-missed", "teach", false)] };
  }
  if (guide.includes("请先对这次绑定作答")) {
    const passed = /\b1[.,]25\b/u.test(input.normalize("NFKC"));
    return { calls: [phase(passed ? "map-passed" : "map-missed", "practice", passed)] };
  }
  return { text: "我们继续。下次碰到不同单位的读数，可以先停一步，把它们写成同一个单位。" };
}

const streamFn: ServerRuntime["streamFn"] = (_model, context, options) => {
  const stream = createAssistantMessageEventStream();
  const message: AssistantMessage = {
    role: "assistant",
    content: [],
    stopReason: "stop",
    timestamp: Date.now(),
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
  const produce = async () => {
    stream.push({ type: "start", partial: message });
    const scripted = reply(context);
    await delay(scripted.hold ? 20_000 : 120, undefined, { signal: options?.signal });
    const content: AssistantMessage["content"] = scripted.text
      ? [{ type: "text", text: scripted.text }]
      : [];
    if (scripted.text)
      stream.push({
        type: "text_delta",
        contentIndex: 0,
        delta: scripted.text,
        partial: { ...message, content },
      });
    const reason = scripted.calls?.length ? "toolUse" : "stop";
    stream.push({
      type: "done",
      reason,
      message: { ...message, stopReason: reason, content: [...content, ...(scripted.calls ?? [])] },
    });
  };
  void produce().catch(() => {
    const reason = options?.signal?.aborted ? "aborted" : "error";
    stream.push({ type: "error", reason, error: { ...message, stopReason: reason } });
  });
  return stream;
};

const port = Number(process.env.EDUHARNESS_DEMO_PORT ?? 3000);
const app = createApp(openDatabase(":memory:"), { model, streamFn, teacher: buildTeacherConfig });
serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, () => {
  console.log(`Offline desk fixture on http://127.0.0.1:${port} (no provider calls)`);
});
