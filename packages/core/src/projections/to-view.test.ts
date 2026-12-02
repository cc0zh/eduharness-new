import { describe, expect, it } from "vitest";
import { projectView } from "../index.js";
import type { NativeMessage, PersistedMessage, SessionRecord } from "../types.js";

const session = (status: SessionRecord["status"], committedKey: string | null): SessionRecord => ({
  sessionId: "session",
  createdAt: 0,
  updatedAt: 0,
  phase: "teach",
  committedKey,
  status,
});

const assistant: NativeMessage = {
  role: "assistant",
  timestamp: 1,
  content: [
    { type: "text", text: "Explain the relation." },
    {
      type: "toolCall",
      id: "q",
      name: "ask_check",
      arguments: { stem: "Why?", committedKey: "secret" },
    },
    {
      type: "toolCall",
      id: "board",
      name: "update_board",
      arguments: { text: "Visible progress" },
    },
    {
      type: "toolCall",
      id: "board-2",
      name: "update_board",
      arguments: { text: "Second board line" },
    },
    {
      type: "toolCall",
      id: "plan",
      name: "plan_init",
      arguments: {
        nodes: [{ nodeId: "scale", objective: "Apply the scale factor", core: true }],
        edges: [],
        committedKey: "secret",
      },
    },
    {
      type: "toolCall",
      id: "calc",
      name: "calc_verify",
      arguments: { expression: "2/3", expected: "private-answer" },
    },
    {
      type: "toolCall",
      id: "pose",
      name: "pose_problem",
      arguments: {
        transferContext: "A changed scale problem",
        committedKey: "pose-answer",
        rubric: "private-rubric",
      },
    },
    {
      type: "toolCall",
      id: "phase",
      name: "transition_phase",
      arguments: { phase: "teach" },
    },
    { type: "thinking", thinking: "the answer is KEY42, rubric RUBRICX" },
  ],
  api: "openai-completions",
  provider: "openai",
  model: "test",
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: "toolUse",
};

const record: PersistedMessage = {
  sessionId: "session",
  seq: 1,
  messageId: "assistant-1",
  message: assistant,
};

describe("projectView", () => {
  it("removes private fields structurally from all student-visible and xray data", () => {
    const result = projectView(session("active", "secret"), [record]);
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(result.dialogue.map((entry) => entry.text).join("\n")).toContain("Why?");
    expect(result.dialogue.map((entry) => entry.text).join("\n")).toContain("Visible progress");
    expect(result.dialogue.map((entry) => entry.text).join("\n")).toContain("Second board line");
    expect(result.dialogue.map((entry) => entry.text).join("\n")).toContain(
      "A changed scale problem",
    );
    expect(result.dialogue.some((entry) => entry.text.includes("plan_init"))).toBe(false);
    expect(result.dialogue.some((entry) => entry.text.includes("Apply the scale factor"))).toBe(
      false,
    );
    expect(JSON.stringify(result)).not.toContain("private-answer");
    expect(JSON.stringify(result)).not.toMatch(/KEY42|RUBRICX/);
    expect(JSON.stringify(result)).not.toContain("pose-answer");
    expect(JSON.stringify(result)).not.toContain("private-rubric");
    expect(result.dialogue.some((entry) => entry.text.includes("2/3"))).toBe(false);
    expect(result.dialogue.some((entry) => entry.text.includes("transition_phase"))).toBe(false);
    const toolCall = result.xray[0]?.message;
    const askCheck =
      toolCall?.role === "assistant"
        ? toolCall.content.find((block) => block.type === "toolCall" && block.name === "ask_check")
        : undefined;
    expect(askCheck?.type).toBe("toolCall");
    if (askCheck?.type === "toolCall")
      expect(askCheck.arguments).not.toHaveProperty("committedKey");
  });

  it("does not redact public text and keeps the same allowlist after completion", () => {
    const user: PersistedMessage = {
      sessionId: "session",
      seq: 2,
      messageId: "user-1",
      message: { role: "user", timestamp: 2, content: "14 is not the same as 4" },
    };
    const active = projectView(session("active", "4"), [user]);
    expect(active.dialogue[0]?.text).toBe("14 is not the same as 4");
    const completed = projectView(session("completed", "secret"), [record]);
    expect(JSON.stringify(completed.dialogue)).not.toContain("secret");
    expect(completed.xray).toEqual(projectView(session("active", "secret"), [record]).xray);
  });

  it("deduplicates repeated persisted records and is independent of input ordering", () => {
    const duplicate = { ...record, message: structuredClone(record.message) };
    const second: PersistedMessage = {
      sessionId: "session",
      seq: 2,
      messageId: "user-1",
      message: { role: "user", timestamp: 2, content: "Reply" },
    };
    const a = projectView(session("active", "secret"), [record, duplicate, second]);
    const b = projectView(session("active", "secret"), [second, duplicate, record]);
    expect(a).toEqual(b);
    expect(a.xray).toHaveLength(2);
  });
});
