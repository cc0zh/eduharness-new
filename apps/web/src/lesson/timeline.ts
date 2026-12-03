import type { HintLevel } from "../../../../packages/core/src/hint-state.js";
import type { ViewProjection } from "./api";

export type Action = "retry" | "request_hint" | "reveal" | "continue";
type Terminal = "awaiting_input" | "run_end" | "run_aborted" | "run_error";
type QuestionTool = NonNullable<ViewProjection["pendingQuestion"]>["toolName"];
type Question = {
  id: string;
  toolName: QuestionTool;
  hintLevel: HintLevel;
  wrong: boolean;
  closed: boolean;
};

export type Entry =
  | { kind: "message"; id: string; seq: number; role: "user" | "assistant"; text: string }
  | { kind: "blocked"; seq: number; questionId?: string; actions: readonly Action[] };

export type DurableFrame = { seq: number; runId: string } & (
  | { type: "run_start" | "run_end" | "run_aborted" | "run_error" }
  | { type: "awaiting_input"; toolCallId: string; toolName: QuestionTool; hintLevel?: HintLevel }
  | { type: "hint_advanced"; toolCallId: string; hintLevel: HintLevel }
  | { type: "answer_failed"; toolCallId: string }
  | { type: "answer_blocked"; toolCallId?: string; actions: readonly Action[] }
  | { type: "tool_end"; toolName: string; isError: boolean }
  | {
      type: "message";
      messageId: string;
      role: string;
      text?: string;
      toolPrompts?: string[];
    }
);

export type Timeline = {
  cursor: number;
  entries: readonly Entry[];
  questions: readonly Question[];
  run?: { id: string; status: "running" | Terminal };
};

export const emptyTimeline: Timeline = { cursor: 0, entries: [], questions: [] };

export type HandoutPage = {
  id: string;
  seq: number;
  topic: string;
  notes: { id: string; text: string }[];
};

export function questionPassed(
  question: Question,
  view: ViewProjection | undefined,
  settled: boolean,
) {
  return question.closed || (settled && view != null && view.pendingQuestion === null);
}

export function applyFrame(previous: Timeline, frame: DurableFrame): Timeline {
  if (frame.seq <= previous.cursor) return previous;
  const next = { ...previous, cursor: frame.seq };
  switch (frame.type) {
    case "message": {
      if (frame.role !== "user" && frame.role !== "assistant") return next;
      // SSE toolPrompts is untyped (questions and board notes alike). Keep
      // the message position but use only typed public question calls for dialogue.
      if (frame.text || frame.toolPrompts?.length)
        next.entries = [
          ...previous.entries,
          {
            kind: "message",
            id: frame.messageId,
            seq: frame.seq,
            role: frame.role,
            text: frame.text ?? "",
          },
        ];
      break;
    }
    case "answer_blocked":
      next.entries = [
        ...previous.entries,
        { kind: "blocked", seq: frame.seq, questionId: frame.toolCallId, actions: frame.actions },
      ];
      break;
    case "answer_failed":
    case "hint_advanced":
      next.questions = previous.questions.map((q) =>
        q.id !== frame.toolCallId
          ? q
          : frame.type === "hint_advanced"
            ? { ...q, hintLevel: frame.hintLevel }
            : { ...q, wrong: true },
      );
      break;
    case "awaiting_input":
      next.run = { id: frame.runId, status: frame.type };
      if (!previous.questions.some((q) => q.id === frame.toolCallId)) {
        // The runtime only replaces a suspended question after a passing verdict.
        next.questions = [
          ...previous.questions.map((q) => (q.closed ? q : { ...q, closed: true })),
          {
            id: frame.toolCallId,
            toolName: frame.toolName,
            hintLevel: frame.hintLevel ?? 0,
            closed: false,
            wrong: false,
          },
        ];
      }
      break;
    case "run_start":
      next.run = { id: frame.runId, status: "running" };
      break;
    case "run_end":
    case "run_aborted":
    case "run_error":
      next.run = { id: frame.runId, status: frame.type };
      break;
  }
  return next;
}

export function publicDesk(view: ViewProjection | undefined) {
  const pages: HandoutPage[] = [];
  const prompts = new Map<string, string>();
  const questionsByMessage = new Map<string, string[]>();
  const checkNodes = new Map<string, string>();
  for (const { message, messageId, seq } of view?.xray ?? []) {
    if (message.role !== "assistant") continue;
    const questions: string[] = [];
    const notes: HandoutPage["notes"] = [];
    let topic = "课堂笔记";
    for (const block of message.content) {
      if (block.type !== "toolCall") continue;
      if (block.name === "update_board" && typeof block.arguments.text === "string") {
        notes.push({ id: block.id, text: block.arguments.text });
      }
      if (block.name === "ask_check") {
        topic = "讲解与检查";
        if (typeof block.arguments.nodeId === "string")
          checkNodes.set(block.id, block.arguments.nodeId);
      }
      if (block.name === "pose_problem") topic = "迁移练习";
      const prompt =
        block.name === "ask_check"
          ? block.arguments.stem
          : block.name === "pose_problem"
            ? block.arguments.transferContext
            : undefined;
      if (typeof prompt === "string") {
        prompts.set(block.id, prompt);
        questions.push(prompt);
      }
    }
    if (questions.length) questionsByMessage.set(messageId, questions);
    if (notes.length) pages.push({ id: messageId, seq, topic, notes });
  }
  if (view?.pendingQuestion)
    prompts.set(view.pendingQuestion.toolCallId, view.pendingQuestion.prompt);
  return { pages, prompts, questionsByMessage, checkNodes };
}
