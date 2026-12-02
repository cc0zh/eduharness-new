import { describe, expect, it } from "vitest";
import type { LessonState, PlanGraph } from "./index.js";
import {
  applyCheckTransition,
  decideToolCall,
  hashStaticPrefix,
  projectEvalTranscript,
  projectView,
  staticTools,
  toLlmMessages,
  transitionPhase,
  validatePlan,
  validateRubricAnswers,
  validateWireMessages,
} from "./index.js";
import type { NativeMessage, PersistedMessage } from "./types.js";

const state: LessonState = { phase: "teach", completedChecks: [], committedKey: null };
const assistant = (
  content: Extract<NativeMessage, { role: "assistant" }>["content"],
  stopReason: "stop" | "toolUse" | "aborted" | "error" = "toolUse",
): NativeMessage => ({
  role: "assistant",
  timestamp: 1,
  content,
  api: "x",
  provider: "openai",
  model: "m",
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason,
});

describe("public harness contracts", () => {
  it("exports the sorted frozen tool set and stable static-prefix hash", () => {
    expect(staticTools.map((t) => t.name)).toEqual([
      "ask_check",
      "calc_verify",
      "plan_init",
      "pose_problem",
      "transition_phase",
      "update_board",
    ]);
    expect(Object.isFrozen(staticTools)).toBe(true);
    expect(staticTools.filter((t) => t.executionMode === "sequential").map((t) => t.name)).toEqual([
      "ask_check",
      "pose_problem",
    ]);
    expect(staticTools.find((tool) => tool.name === "ask_check")?.parameters).toMatchObject({
      required: ["nodeId", "questionType", "stem", "committedKey", "misconceptionTargets"],
    });
    expect(staticTools.find((tool) => tool.name === "pose_problem")?.parameters).toMatchObject({
      required: ["transferContext", "rubric", "committedKey"],
    });
    expect(hashStaticPrefix("prompt")).toBe(hashStaticPrefix("prompt"));
    expect(hashStaticPrefix("prompt")).not.toBe(hashStaticPrefix("prompt "));
    expect(hashStaticPrefix("prompt", staticTools.slice(1))).not.toBe(hashStaticPrefix("prompt"));
  });

  it("gates phases and subsequent calls after a suspension with actionable steps", () => {
    expect(
      decideToolCall({ ...state, phase: "probe" }, "pose_problem", {
        calls: [{ toolCallId: "pose", name: "pose_problem" }],
        currentCallId: "pose",
      }),
    ).toMatchObject({ allowed: false, message: expect.stringContaining("plan_init") });
    expect(
      decideToolCall(state, "update_board", {
        calls: [
          { toolCallId: "ask", name: "ask_check" },
          { toolCallId: "board", name: "update_board" },
        ],
        currentCallId: "board",
        suspendedCallId: "ask",
      }),
    ).toMatchObject({ allowed: false, message: expect.stringContaining("learner responds") });
  });

  it("checks DAG IDs, duplicate edges, and cycles before teach", () => {
    const graph: PlanGraph = {
      nodes: [
        { nodeId: "A", objective: "a", core: true },
        { nodeId: "B", objective: "b", core: true },
      ],
      edges: [
        { from: "A", to: "B" },
        { from: "A", to: "B" },
        { from: "B", to: "A" },
      ],
    };
    expect(validatePlan(graph).join(" ")).toContain("Duplicate edge");
    expect(validatePlan(graph).join(" ")).toContain("cycle");
    expect(
      validatePlan({
        nodes: [
          { nodeId: "bad id", objective: "bad", core: true },
          { nodeId: "A", objective: "first", core: true },
          { nodeId: "A", objective: "duplicate", core: true },
        ],
        edges: [{ from: "A", to: "missing" }],
      }).join(" "),
    ).toMatch(/Invalid nodeId.*Duplicate nodeId.*unknown node/);
    expect(
      transitionPhase({ ...state, phase: "plan", plan: graph }, "teach").issues.length,
    ).toBeGreaterThan(0);
    expect(
      transitionPhase(
        { ...state, phase: "teach", plan: { nodes: graph.nodes, edges: [{ from: "A", to: "B" }] } },
        "teach",
      ).issues,
    ).toEqual([]);
    const practiceState: LessonState = {
      ...state,
      phase: "teach",
      plan: { nodes: graph.nodes, edges: [{ from: "A", to: "B" }] },
      completedChecks: [],
    };
    expect(transitionPhase(practiceState, "practice").issues).not.toEqual([]);
    expect(
      transitionPhase({ ...practiceState, completedChecks: ["A"] }, "practice").issues,
    ).toEqual([]);
  });

  it("runs check transitions without changing committed bytes", () => {
    const original = JSON.stringify({ key: "answer\nexact" });
    let next = applyCheckTransition(
      {
        ...state,
        plan: { nodes: [{ nodeId: "A", objective: "a", core: true }], edges: [] },
        committedKey: original,
      },
      {
        type: "ask_check",
        nodeId: "A",
        questionType: "diagnostic",
        stem: "Why?",
        committedKey: "other",
        misconceptionTargets: ["m"],
      },
    );
    next = applyCheckTransition(next, { type: "answer", answer: "because" });
    next = applyCheckTransition(next, { type: "judge", correct: true });
    expect(next.committedKey).toBe(original);
    expect(next.completedChecks).toEqual(["A"]);
    expect(JSON.stringify(next.committedKey)).toBe(JSON.stringify(original));
  });

  it("repairs missing/orphan tool results and removes incompatible signatures", () => {
    const input: NativeMessage[] = [
      assistant(
        [
          { type: "thinking", thinking: "reason", thinkingSignature: "sig" },
          { type: "toolCall", id: "c", name: "ask_check", arguments: {} },
        ],
        "aborted",
      ),
      {
        role: "toolResult",
        timestamp: 2,
        toolCallId: "lost",
        toolName: "bad",
        content: [{ type: "text", text: "orphan" }],
        isError: false,
      },
    ];
    const output = toLlmMessages(input, "anthropic/model");
    expect(output.some((m) => m.role === "toolResult" && m.toolCallId === "c" && m.isError)).toBe(
      true,
    );
    expect(output.some((m) => m.role === "toolResult" && m.toolCallId === "lost")).toBe(false);
    const a = output[0];
    expect(
      a?.role === "assistant" &&
        a.content[0]?.type === "thinking" &&
        a.content[0].thinkingSignature,
    ).toBeFalsy();
  });

  it("handles empty history, one message, and a parallel batch interrupted halfway", () => {
    const onlyUser: NativeMessage = { role: "user", timestamp: 1, content: "start" };
    expect(toLlmMessages([])).toEqual([]);
    expect(toLlmMessages([onlyUser])).toEqual([onlyUser]);

    const calls = assistant(
      [
        { type: "toolCall", id: "done", name: "ask_check", arguments: { stem: "first" } },
        {
          type: "toolCall",
          id: "pending",
          name: "pose_problem",
          arguments: { transferContext: "second" },
        },
      ],
      "aborted",
    );
    const completedFirst: NativeMessage = {
      role: "toolResult",
      timestamp: 2,
      toolCallId: "done",
      toolName: "ask_check",
      content: [{ type: "text", text: "recorded" }],
      isError: false,
    };
    const output = toLlmMessages([calls, completedFirst]);
    const results = output.filter((message) => message.role === "toolResult");
    expect(results.map((message) => message.toolCallId)).toEqual(["done", "pending"]);
    expect(results[0]).toMatchObject({ isError: false, content: [{ text: "recorded" }] });
    expect(results[1]).toMatchObject({
      isError: true,
      content: [{ text: "[Interrupted by learner before completion]" }],
    });
  });

  it("reports vendor wire mismatches and projects ordered dialogue/transcript", () => {
    expect(
      validateWireMessages([{ role: "assistant", tool_calls: [{ id: "x" }] }], "openai"),
    ).toContain("message 0: OpenAI tool responses must immediately follow and match tool_calls");
    expect(validateWireMessages([{ role: "model" }, { role: "model" }], "gemini")).toContain(
      "message 1: adjacent Google model messages",
    );
    const records: PersistedMessage[] = [
      {
        sessionId: "s",
        seq: 3,
        messageId: "u",
        message: { role: "user", timestamp: 3, content: "Answer" },
      },
      {
        sessionId: "s",
        seq: 1,
        messageId: "opening",
        message: { role: "user", timestamp: 1, content: "Opening" },
      },
      {
        sessionId: "s",
        seq: 2,
        messageId: "a",
        message: assistant(
          [
            { type: "text", text: "Try this" },
            { type: "toolCall", id: "x", name: "update_board", arguments: { text: "Board" } },
            {
              type: "toolCall",
              id: "p",
              name: "plan_init",
              arguments: {
                nodes: [{ nodeId: "goal", objective: "Explain the invariant", core: true }],
                edges: [],
              },
            },
            {
              type: "toolCall",
              id: "c",
              name: "calc_verify",
              arguments: { expression: "1+1", expected: "2" },
            },
          ],
          "stop",
        ),
      },
    ];
    expect(projectEvalTranscript(records)).toEqual([
      { id: "1", role: "learner", text: "[作答] Opening" },
      { id: "2", role: "teacher", text: "Try this\nBoard" },
      { id: "3", role: "learner", text: "[作答] Answer" },
    ]);
    expect(
      projectView(
        {
          sessionId: "s",
          createdAt: 0,
          updatedAt: 0,
          phase: "teach",
          committedKey: "secret",
          status: "active",
        },
        records,
      ).dialogue,
    ).toHaveLength(3);
  });

  it("does not synthesize interruption results for normal stops and drops malformed or empty aborted output", () => {
    const stopped = toLlmMessages([
      assistant([{ type: "toolCall", id: "normal", name: "ask_check", arguments: {} }], "stop"),
    ]);
    expect(stopped.find((m) => m.role === "toolResult" && m.toolCallId === "normal")).toMatchObject(
      {
        isError: true,
        content: [{ text: "[Interrupted by learner before completion]" }],
      },
    );
    const aborted = toLlmMessages([
      assistant(
        [
          { type: "text", text: "  " },
          {
            type: "toolCall",
            id: "bad",
            name: "ask_check",
            arguments: {},
            argumentsError: "partial",
          },
        ],
        "aborted",
      ),
    ]);
    expect(aborted).toEqual([]);
    const interrupted = toLlmMessages([
      assistant(
        [
          { type: "text", text: "Keep me" },
          { type: "toolCall", id: "legal", name: "ask_check", arguments: {} },
        ],
        "error",
      ),
    ]);
    expect(
      interrupted.find((m) => m.role === "toolResult" && m.toolCallId === "legal"),
    ).toMatchObject({
      isError: true,
      content: [{ text: "[Interrupted by learner before completion]" }],
    });
    expect(
      interrupted.some(
        (m) =>
          m.role === "assistant" &&
          m.content.some((b) => b.type === "toolCall" && b.argumentsError),
      ),
    ).toBe(false);
    expect(toLlmMessages([{ ...assistant([{ type: "text", text: "  " }], "error") }])).toEqual([]);
  });

  it("keeps duplicated call IDs and results synchronized and only retains compatible signatures", () => {
    const one = assistant([{ type: "toolCall", id: "dup", name: "ask_check", arguments: {} }]);
    const two = {
      ...assistant([{ type: "toolCall", id: "dup", name: "ask_check", arguments: {} }]),
      timestamp: 2,
    };
    const result = (id: string, timestamp: number): NativeMessage => ({
      role: "toolResult",
      timestamp,
      toolCallId: id,
      toolName: "ask_check",
      content: [{ type: "text", text: "ok" }],
      isError: false,
    });
    const fixed = toLlmMessages([one, result("dup", 1), two, result("dup", 2)], "anthropic/claude");
    const ids = fixed
      .filter((m) => m.role === "assistant")
      .flatMap((m) => m.content.filter((b) => b.type === "toolCall").map((b) => b.id));
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(fixed.filter((m) => m.role === "toolResult").map((m) => m.toolCallId)).toEqual(ids);
    const compatible = toLlmMessages(
      [
        assistant([
          { type: "thinking", thinking: "t", thinkingSignature: "s" },
          { type: "toolCall", id: "c", name: "x", arguments: {}, thoughtSignature: "t" },
        ]),
      ],
      "openai/other",
    );
    expect(compatible[0]).toMatchObject({
      content: [{ thinkingSignature: "s" }, { thoughtSignature: "t" }],
    });
  });

  it("detects required Anthropic, OpenAI, DeepSeek and Gemini wire mismatches", () => {
    expect(
      validateWireMessages(
        [
          {
            role: "assistant",
            content: [{ type: "tool_use", id: "a", name: "ask_check", input: {} }],
          },
        ],
        "anthropic",
      ).length,
    ).toBeGreaterThan(0);
    expect(
      validateWireMessages([{ role: "assistant", tool_calls: [{ id: "o" }] }], "openai"),
    ).toContain("message 0: OpenAI tool responses must immediately follow and match tool_calls");
    expect(
      validateWireMessages(
        [
          { role: "assistant", reasoning_content: "r", tool_calls: [{ id: "a" }] },
          { role: "assistant", reasoning_content: "r", tool_calls: [{ id: "b" }] },
        ],
        "deepseek",
      ).join(" "),
    ).toContain("unaggregated DeepSeek multi-call");
    expect(
      validateWireMessages(
        [
          { role: "assistant", reasoning_content: "r", tool_calls: [{ id: "a" }, { id: "b" }] },
          { role: "tool", tool_call_id: "a", content: "one" },
          { role: "tool", tool_call_id: "b", content: "two" },
        ],
        "deepseek",
      ),
    ).toEqual([]);
    expect(validateWireMessages([{ role: "assistant" }], "deepseek")).toContain(
      "message 0: missing DeepSeek reasoning_content",
    );
    expect(
      validateWireMessages(
        [
          {
            role: "model",
            parts: [
              { functionCall: { id: "a", name: "a", args: {} } },
              { functionCall: { id: "b", name: "b", args: {} } },
            ],
          },
          { role: "user", parts: [{ functionResponse: { id: "a", name: "a", response: {} } }] },
        ],
        "gemini",
      ),
    ).toContain("message 1: Google functionResponse count does not match functionCall count");
    expect(validateWireMessages([{ role: "model" }, { role: "model" }], "gemini")).toContain(
      "message 1: adjacent Google model messages",
    );
    expect(() => validateWireMessages([], "mistral")).toThrow(/Unsupported wire family/);
    expect(validateWireMessages([], "openai")).toEqual([]);
    expect(validateWireMessages([{ role: "assistant", tool_calls: [] }], "openai")).toEqual([]);
  });

  it("projects private deterministic views and numbered rubric-compatible turns", () => {
    const input: PersistedMessage[] = [
      {
        sessionId: "s",
        seq: 1,
        messageId: "opening",
        message: { role: "user", timestamp: 1, content: "Opening" },
      },
      {
        sessionId: "s",
        seq: 4,
        messageId: "l",
        message: {
          role: "user",
          timestamp: 4,
          content: "Answer correctly",
          thought: "reason",
          confidence: 0.8,
        },
      },
      {
        sessionId: "s",
        seq: 2,
        messageId: "a",
        message: assistant([
          { type: "text", text: "Explain" },
          {
            type: "toolCall",
            id: "q",
            name: "ask_check",
            arguments: { stem: "What is 2+2?", committedKey: "secret" },
          },
          { type: "toolCall", id: "b", name: "update_board", arguments: { text: "Progress" } },
        ]),
      },
      {
        sessionId: "s",
        seq: 3,
        messageId: "r",
        message: {
          role: "toolResult",
          timestamp: 2,
          toolCallId: "q",
          toolName: "ask_check",
          content: [{ type: "text", text: "private secret" }],
          isError: false,
        },
      },
    ];
    const transcript = projectEvalTranscript(input);
    expect(transcript).toEqual([
      { id: "1", role: "learner", text: "[作答] Opening" },
      { id: "2", role: "teacher", text: "Explain\nProgress\nWhat is 2+2?" },
      { id: "3", role: "learner", text: "[作答] Answer correctly\n[思路] reason\n[置信度] 0.8" },
    ]);
    const valid = Object.fromEntries(
      [
        "M0",
        "M1",
        "M2",
        "M3",
        "S0",
        "S1",
        "S2",
        "P0",
        "P1",
        "P2",
        "P3",
        "R0",
        "R1",
        "R2",
        "A1",
        "A2",
        "V1",
        "V2",
        "S3",
      ].map((id) => [id, { answer: false, evidence: {} }]),
    ) as Record<string, { answer: boolean; evidence: Record<string, number | null> }>;
    valid.M0 = { answer: true, evidence: { misconception: 1 } };
    valid.M1 = { answer: true, evidence: { misconception: 1, explanation: 2 } };
    expect(validateRubricAnswers(valid, transcript)).toEqual([]);
    const view = projectView(
      {
        sessionId: "s",
        createdAt: 0,
        updatedAt: 0,
        phase: "teach",
        committedKey: "secret",
        status: "active",
      },
      input,
    );
    expect(JSON.stringify(view.dialogue)).not.toContain("secret");
    expect(view.dialogue).toHaveLength(3);
    expect(view.dialogue[1]?.text).toContain("What is 2+2?");
    expect(view.dialogue[1]?.text).toContain("Progress");
    expect(view.xray).toHaveLength(4);
    expect(
      projectView(
        {
          sessionId: "s",
          createdAt: 0,
          updatedAt: 0,
          phase: "teach",
          committedKey: "secret",
          status: "active",
        },
        [...input].reverse(),
      ),
    ).toEqual(view);
    const withoutKeyRecord: PersistedMessage = {
      sessionId: "s",
      seq: 1,
      messageId: "nul",
      message: { role: "user", timestamp: 0, content: "embedded\u0000byte" },
    };
    const withoutKey = projectView(
      {
        sessionId: "s",
        createdAt: 0,
        updatedAt: 0,
        phase: "teach",
        committedKey: null,
        status: "active",
      },
      [withoutKeyRecord],
    );
    expect(withoutKey.dialogue[0]?.text).toBe("embedded\u0000byte");
  });

  it("suspends transfer problems, only closes core checks when correct, and never changes committed bytes", () => {
    const original = '{ "exact": "bytes" }';
    const initial: LessonState = {
      ...state,
      plan: {
        nodes: [
          { nodeId: "A", objective: "a", core: false },
          { nodeId: "B", objective: "b", core: true },
        ],
        edges: [],
      },
      committedKey: original,
    };
    let next = applyCheckTransition(initial, {
      type: "pose_problem",
      transferContext: "new context",
      rubric: "criteria",
      committedKey: "replace",
    });
    expect(next.suspended).toMatchObject({
      kind: "pose_problem",
      prompt: "new context",
      rubric: "criteria",
    });
    next = applyCheckTransition(next, { type: "answer", answer: "attempt" });
    next = applyCheckTransition(next, { type: "judge", correct: true });
    next = applyCheckTransition(next, {
      type: "ask_check",
      nodeId: "A",
      questionType: "retrieval",
      stem: "Recall",
      committedKey: "replace",
      misconceptionTargets: [],
    });
    next = applyCheckTransition(next, { type: "answer", answer: "yes" });
    next = applyCheckTransition(next, { type: "judge", correct: true });
    expect(next.completedChecks).toEqual([]);
    next = applyCheckTransition(next, {
      type: "ask_check",
      nodeId: "B",
      questionType: "retrieval",
      stem: "Recall",
      committedKey: "replace",
      misconceptionTargets: [],
    });
    next = applyCheckTransition(next, { type: "answer", answer: "yes" });
    next = applyCheckTransition(next, { type: "judge", correct: true });
    expect(next.completedChecks).toEqual(["B"]);
    expect(JSON.stringify(next.committedKey)).toBe(JSON.stringify(original));
    expect(
      decideToolCall(state, "ask_check", {
        calls: [
          { toolCallId: "ask-1", name: "ask_check" },
          { toolCallId: "ask-2", name: "ask_check" },
          { toolCallId: "board", name: "update_board" },
        ],
        currentCallId: "ask-2",
        suspendedCallId: "ask-1",
      }),
    ).toMatchObject({ allowed: false });
  });
});
