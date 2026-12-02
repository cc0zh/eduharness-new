import { Agent, type AgentTool, type StreamFn } from "@earendil-works/pi-agent-core";
import type { Api, Message, Model, UserMessage } from "@earendil-works/pi-ai";
import {
  applyCheckTransition,
  type CheckEvent,
  decideToolCall,
  type LessonPhase,
  type LessonState,
  type NativeMessage,
  type PlanGraph,
  toLlmMessages,
  transitionPhase,
  validatePlan,
} from "../../../packages/core/src/index.js";
import type { Arm, PendingQuestion } from "./session-store.js";

export interface TeacherConfig {
  arm: Arm;
  systemPrefix: string;
  dynamicTail(state: unknown): string;
  tools: AgentTool[];
  maskEnabled: boolean;
  suspensionEnabled: boolean;
  committedKeyEnabled: boolean;
}

export interface ServerRuntime {
  teacher(arm: Arm): TeacherConfig;
  model: Model<Api>;
  streamFn: StreamFn;
  /** Optional trusted, structured judgment. Undefined is not a judgment. */
  judgeAnswer?(question: NonNullable<LessonState["suspended"]>): boolean | undefined;
}

export function createRunAgent(
  sessionId: string,
  teacher: TeacherConfig,
  model: Model<Api>,
  streamFn: StreamFn,
  history: NativeMessage[],
  initialLesson: LessonState,
) {
  const tools = teacher.tools.map((tool) =>
    teacher.suspensionEnabled && isQuestion(tool.name)
      ? { ...tool, executionMode: "sequential" as const }
      : tool,
  );
  let lesson = initialLesson;
  let pending: PendingQuestion | undefined;
  let injectedTail: UserMessage | undefined;

  const agent = new Agent({
    sessionId,
    initialState: {
      systemPrompt: teacher.systemPrefix,
      tools,
      model,
      // The SQLite transcript stores only native messages; pi owns the provider transcript.
      messages: toLlmMessages(history) as Message[],
    },
    streamFn,
    toolExecution: teacher.maskEnabled ? "sequential" : "parallel",
    prepareRequest: ({ context }) => {
      const messages = context.messages.filter((message) => message !== injectedTail);
      const tail = teacher.dynamicTail(lesson);
      // pi folds later system messages into the first system message on some APIs.
      // This is request-only lesson data, not system instructions or a learner turn.
      injectedTail = tail
        ? { role: "user", content: `[Lesson runtime context]\n${tail}`, timestamp: Date.now() }
        : undefined;
      if (injectedTail) messages.push(injectedTail);
      return { context: { ...context, messages } };
    },
    beforeToolCall: async ({ assistantMessage, toolCall }) => {
      const calls = assistantMessage.content.flatMap((block) =>
        block.type === "toolCall" ? [{ toolCallId: block.id, name: block.name }] : [],
      );
      if (pending && !teacher.maskEnabled) {
        return { block: true, reason: "Wait for the learner's answer.", terminate: true };
      }
      if (!teacher.maskEnabled) return;
      const decision = decideToolCall(lesson, toolCall.name, {
        calls,
        currentCallId: toolCall.id,
        suspendedCallId: pending?.toolCallId,
      });
      if (!decision.allowed) return { block: true, reason: decision.message, terminate: !!pending };
    },
    afterToolCall: async ({ toolCall, args, isError }, signal) => {
      if (signal?.aborted || isError) return;
      const { name, id } = toolCall;
      if (teacher.suspensionEnabled && isQuestion(name)) {
        const event = Object.assign({}, args, { type: name }) as Extract<
          CheckEvent,
          { type: typeof name }
        >;
        const next = applyCheckTransition(lesson, event);
        if (next === lesson || !next.suspended) return denied("Cannot open another question now.");
        lesson = teacher.committedKeyEnabled
          ? next
          : {
              ...next,
              committedKey: lesson.committedKey,
              suspended: { ...next.suspended, committedKey: "" },
            };
        pending = { toolName: name, toolCallId: id };
        return { terminate: true };
      }
      if (teacher.maskEnabled && name === "plan_init") {
        const plan = args as PlanGraph;
        const issues = validatePlan(plan);
        if (issues.length) return denied(issues.join(" "));
        lesson = { ...lesson, plan };
      }
      if (teacher.maskEnabled && name === "transition_phase") {
        const transition = transitionPhase(lesson, (args as { phase: LessonPhase }).phase);
        if (transition.issues.length) return denied(transition.issues.join(" "));
        lesson = transition.state;
      }
    },
    finishTurn: (_turn, signal) => (pending || signal?.aborted ? { action: "end" } : undefined),
  });

  return { agent, lesson: () => lesson, pending: () => pending };
}

function isQuestion(name: string): name is PendingQuestion["toolName"] {
  return name === "ask_check" || name === "pose_problem";
}

function denied(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}
