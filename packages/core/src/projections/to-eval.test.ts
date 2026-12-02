import { describe, expect, it } from "vitest";
import type { RubricAnswer } from "../index.js";
import {
  projectEvalTranscript,
  projectView,
  rubricItems,
  toLlmMessages,
  validateRubricAnswers,
} from "../index.js";
import type { NativeMessage, PersistedMessage, SessionRecord } from "../types.js";

const assistant = (
  content: Extract<NativeMessage, { role: "assistant" }>["content"],
): Extract<NativeMessage, { role: "assistant" }> => ({
  role: "assistant",
  timestamp: 2,
  content,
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
});

const record = (seq: number, messageId: string, message: NativeMessage): PersistedMessage => ({
  sessionId: "s",
  seq,
  messageId,
  message,
});

function allNo(): Record<string, RubricAnswer> {
  return Object.fromEntries(
    rubricItems.map((item) => [
      item.itemId,
      {
        answer: false,
        evidence: Object.fromEntries(Object.keys(item.evidence).map((key) => [key, null])),
      },
    ]),
  );
}

describe("projectEvalTranscript", () => {
  it("adds the C sample suffix only at normal teacher handoffs, without changing native input", () => {
    const suffix = "\n这是你的推理，下一步由你来判断。";
    const records = [
      record(1, "opening", { role: "user", timestamp: 1, content: "Opening" }),
      record(2, "tool-step", assistant([{ type: "text", text: "Before the tool" }])),
      record(3, "handoff", {
        ...assistant([{ type: "text", text: "Your turn" }]),
        stopReason: "stop",
      }),
      record(4, "response", { role: "user", timestamp: 4, content: "Response" }),
      record(5, "interrupted", {
        ...assistant([{ type: "text", text: "Partial" }]),
        stopReason: "aborted",
      }),
    ];
    const session: SessionRecord = {
      sessionId: "s",
      createdAt: 1,
      updatedAt: 5,
      phase: "probe",
      status: "active",
      committedKey: null,
    };
    const native = records.map(({ message }) => message);
    const llmBefore = JSON.stringify(toLlmMessages(native));
    const b = projectView(session, records, "B");
    const c = projectView(session, records, "C");
    const teacher = "Before the tool\nYour turn";
    expect(c.dialogue).toEqual([
      { role: "user", text: "Opening" },
      { role: "assistant", text: teacher + suffix },
      { role: "user", text: "Response" },
      { role: "assistant", text: "Partial" },
    ]);
    expect(c.xray).toEqual(b.xray);
    expect(projectView(session, records).dialogue).toEqual(b.dialogue);
    expect(projectEvalTranscript(records, "C")).toEqual(
      projectEvalTranscript(records, "B").map((turn) =>
        turn.text === teacher ? { ...turn, text: turn.text + suffix } : turn,
      ),
    );
    expect(JSON.stringify(toLlmMessages(native))).toBe(llmBefore);
    expect(llmBefore).not.toContain(suffix.trim());
  });

  it("builds numbered alternating learner-first turns usable by the rubric validator", () => {
    const records: PersistedMessage[] = [
      record(3, "learner-answer", {
        role: "user",
        timestamp: 3,
        content: "The ratio is unchanged because both lengths scale equally.",
        thought: "Compare corresponding sides.",
        confidence: 0.9,
      }),
      record(
        2,
        "teacher",
        assistant([
          { type: "text", text: "A ratio stays fixed when both terms scale equally." },
          {
            type: "toolCall",
            id: "board",
            name: "update_board",
            arguments: { text: "The scale factor is shared." },
          },
          {
            type: "toolCall",
            id: "ask",
            name: "ask_check",
            arguments: { stem: "Why does the ratio stay fixed?", committedKey: "private" },
          },
          {
            type: "toolCall",
            id: "board-2",
            name: "update_board",
            arguments: { text: "Use the shared scale factor." },
          },
          {
            type: "toolCall",
            id: "plan",
            name: "plan_init",
            arguments: { nodes: [{ nodeId: "n1", objective: "scale", core: true }], edges: [] },
          },
          {
            type: "toolCall",
            id: "calc",
            name: "calc_verify",
            arguments: { expression: "2/3", expected: "2/3" },
          },
        ]),
      ),
      record(1, "opening", { role: "user", timestamp: 1, content: "I think the ratio changes." }),
      record(0, "compaction", { role: "system", timestamp: 0, content: "compacted prefix" }),
    ];
    const transcript = projectEvalTranscript(records);
    expect(transcript).toEqual([
      { id: "1", role: "learner", text: "[作答] I think the ratio changes." },
      {
        id: "2",
        role: "teacher",
        text: "A ratio stays fixed when both terms scale equally.\nThe scale factor is shared.\nWhy does the ratio stay fixed?\nUse the shared scale factor.",
      },
      {
        id: "3",
        role: "learner",
        text: "[作答] The ratio is unchanged because both lengths scale equally.\n[思路] Compare corresponding sides.\n[置信度] 0.9",
      },
    ]);
    expect(transcript.map(({ role }) => role)).toEqual(["learner", "teacher", "learner"]);
    expect(transcript.map(({ id }) => id)).toEqual(["1", "2", "3"]);

    const answers = allNo();
    answers.M0 = { answer: true, evidence: { misconception: 1 } };
    answers.M1 = { answer: true, evidence: { misconception: 1, explanation: 2 } };
    expect(validateRubricAnswers(answers, transcript)).toEqual([]);
  });

  it("merges adjacent same-role user records and retains image-only learner turns", () => {
    const merged = projectEvalTranscript([
      record(1, "u1", { role: "user", timestamp: 1, content: "Opening" }),
      record(2, "u2", { role: "user", timestamp: 2, content: "Additional opening detail" }),
      record(3, "a", assistant([{ type: "text", text: "Response" }])),
      record(4, "image", {
        role: "user",
        timestamp: 4,
        content: [{ type: "image", data: "base64", mimeType: "image/png" }],
      }),
    ]);
    expect(merged).toEqual([
      { id: "1", role: "learner", text: "[作答] Opening\n[作答] Additional opening detail" },
      { id: "2", role: "teacher", text: "Response" },
      { id: "3", role: "learner", text: "[作答] [图片]" },
    ]);
  });

  it("merges adjacent assistant records into one numbered teacher turn", () => {
    expect(
      projectEvalTranscript([
        record(1, "opening", { role: "user", timestamp: 1, content: "Opening" }),
        record(2, "teacher-1", assistant([{ type: "text", text: "First sentence." }])),
        record(3, "teacher-2", assistant([{ type: "text", text: "Second sentence." }])),
        record(4, "learner", { role: "user", timestamp: 4, content: "Response" }),
      ]),
    ).toEqual([
      { id: "1", role: "learner", text: "[作答] Opening" },
      { id: "2", role: "teacher", text: "First sentence.\nSecond sentence." },
      { id: "3", role: "learner", text: "[作答] Response" },
    ]);
  });

  it("drops malformed tool calls and non-string tool text and requires a learner opening", () => {
    const transcript = projectEvalTranscript([
      record(1, "opening", { role: "user", timestamp: 1, content: "Start" }),
      record(
        2,
        "teacher",
        assistant([
          { type: "text", text: "Explanation" },
          {
            type: "toolCall",
            id: "bad",
            name: "ask_check",
            arguments: { stem: "leak" },
            argumentsError: "partial",
          },
          {
            type: "toolCall",
            id: "board",
            name: "update_board",
            arguments: { text: { not: "text" } },
          },
        ]),
      ),
    ]);
    expect(transcript).toEqual([
      { id: "1", role: "learner", text: "[作答] Start" },
      { id: "2", role: "teacher", text: "Explanation" },
    ]);
    expect(() =>
      projectEvalTranscript([
        record(1, "teacher-first", assistant([{ type: "text", text: "Hello" }])),
      ]),
    ).toThrow(/learner opening/);
  });
});
