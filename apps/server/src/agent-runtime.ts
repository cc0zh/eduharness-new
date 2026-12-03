import { Agent, type AgentTool, type StreamFn } from "@earendil-works/pi-agent-core";
import type { Api, Message, Model, ThinkingLevel, UserMessage } from "@earendil-works/pi-ai";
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
import { verifyCalculation } from "./calculation.js";
import type { Arm, PendingQuestion } from "./session-store.js";

export type ToolDefinition = Omit<AgentTool, "execute">;

export interface TeacherConfig {
  arm: Arm;
  systemPrefix: string;
  dynamicTail(state: unknown): string;
  tools: readonly ToolDefinition[];
  maskEnabled: boolean;
  suspensionEnabled: boolean;
  committedKeyEnabled: boolean;
}

export interface ServerRuntime {
  teacher(arm: Arm): TeacherConfig;
  model: Model<Api>;
  streamFn: StreamFn;
  thinkingLevel?: ThinkingLevel;
  /** Only an isolated experiment host marks its own cancellations as injections. */
  abortExperiment?: boolean;
  /** Observer for an executing tool; the live harness can hold one call for a disconnect. */
  onToolExecuting?(toolCallId: string, toolName: string): void | Promise<void>;
  onRunError?(runId: string, error: unknown): void;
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
  thinkingLevel?: ThinkingLevel,
  onToolExecuting?: ServerRuntime["onToolExecuting"],
  alreadyCommitted?: (toolCallId: string) => boolean,
  outputPolicy?: {
    hintOnly: boolean;
    blocks: (message: Extract<NativeMessage, { role: "assistant" }>) => boolean;
  },
) {
  const hintOnly = outputPolicy?.hintOnly === true;
  const lastLearner = history
    .slice()
    .reverse()
    .find(
      (message): message is Extract<NativeMessage, { role: "user" }> =>
        message.role === "user" && message.confidence !== undefined,
    );
  const enteringLevel = initialLesson.hint?.level;
  const earnedHint = () =>
    (lesson.hint?.level ?? 0) > (enteringLevel ?? 0) &&
    initialLesson.hint?.toolCallId === lesson.hint?.toolCallId;
  let hintReply = hintOnly;
  let blockedOutput = false;
  let lesson = {
    ...initialLesson,
    turnsInPhase: (initialLesson.turnsInPhase ?? 0) + (hintOnly ? 0 : 1),
  };
  let pending: PendingQuestion | undefined;
  let injectedTail: UserMessage | undefined;
  // An admitted learner message is already durable when Runs creates the agent.
  // Count only native user rows, never provider continuations or the request-only tail.
  const studentTurn = teacher.suspensionEnabled
    ? 0
    : history.filter((message) => message.role === "user").length;

  function suspend(name: PendingQuestion["toolName"], id: string, args: unknown) {
    if (alreadyCommitted?.(id)) throw new Error("Question toolCallId was already committed.");
    const event = { ...(args as object), type: name } as Extract<CheckEvent, { type: typeof name }>;
    let next = applyCheckTransition(lesson, event);
    if (next === lesson || !next.suspended) throw new Error("Cannot open another question now.");
    if (teacher.committedKeyEnabled)
      next = applyCheckTransition(next, { type: "locked", toolCallId: id });
    const suspended = next.suspended;
    if (!suspended) throw new Error("Missing question after lock.");
    lesson = {
      ...next,
      turnsInPhase: lesson.turnsInPhase,
      ...(teacher.committedKeyEnabled
        ? {}
        : {
            committedKey: lesson.committedKey,
            suspended: { ...suspended, committedKey: "", answerPoints: undefined },
          }),
    };
    pending = { toolName: name, toolCallId: id };
    return { ...result("Awaiting learner input."), terminate: true };
  }

  const handlers: Record<string, (id: string, args: unknown) => ReturnType<typeof result>> = {
    plan_init: (_id, args) => {
      const plan = args as PlanGraph;
      const issues = validatePlan(plan);
      if (issues.length) throw new Error(issues.join(" "));
      lesson = {
        ...lesson,
        plan,
        ...(lesson.taughtNodes ? { taughtNodes: [] } : {}),
        ...(lesson.postedTeachChecks ? { postedTeachChecks: [] } : {}),
      };
      return result("Plan recorded.");
    },
    // The public board text is the durable native tool call's text argument.
    update_board: () => result("Board updated."),
    calc_verify: (_id, args) => {
      const { expression, expected } = args as { expression: string; expected: string };
      return result(JSON.stringify(verifyCalculation(expression, expected)));
    },
    transition_phase: (_id, args) => {
      const { phase, checkPassed } = args as { phase: LessonPhase; checkPassed?: boolean };
      let proposed: LessonState = lesson;
      const grading = checkPassed !== undefined && lesson.suspended?.answer !== undefined;
      if (grading) {
        proposed = applyCheckTransition(lesson, { type: "judge", correct: checkPassed });
      }
      if (!teacher.suspensionEnabled && lesson.phase === "teach" && phase === "practice") {
        proposed = {
          ...lesson,
          taughtNodes: (lesson.postedTeachChecks ?? [])
            .filter((check) => check.studentTurn < studentTurn)
            .map((check) => check.nodeId),
        };
      }
      const failed = proposed.hint?.wrongAttempts !== lesson.hint?.wrongAttempts;
      const transition = transitionPhase(
        proposed,
        failed ? lesson.phase : phase,
        teacher.suspensionEnabled ? "passed-check" : "taught-node",
      );
      if (transition.issues.length) {
        if (!grading) throw new Error(transition.issues.join(" "));
        lesson = { ...proposed, turnsInPhase: lesson.turnsInPhase };
        return result(`Grade recorded. Phase unchanged: ${lesson.phase}.`);
      }
      lesson = {
        ...transition.state,
        turnsInPhase: lesson.phase === transition.state.phase ? lesson.turnsInPhase : 0,
      };
      return result(`Phase: ${lesson.phase}.`);
    },
    ask_check: (id, args) => {
      if (teacher.suspensionEnabled) return suspend("ask_check", id, args);
      const { nodeId, stem } = args as { nodeId: string; stem: string };
      const posted = lesson.postedTeachChecks ?? [];
      if (
        lesson.phase === "teach" &&
        stem.trim() &&
        lesson.plan?.nodes.some((node) => node.core && node.nodeId === nodeId) &&
        !posted.some((check) => check.nodeId === nodeId)
      )
        lesson = { ...lesson, postedTeachChecks: [...posted, { nodeId, studentTurn }] };
      return result("Question posted.");
    },
    pose_problem: (id, args) =>
      teacher.suspensionEnabled ? suspend("pose_problem", id, args) : result("Question posted."),
  };
  const tools: AgentTool[] = teacher.tools.map((tool) => ({
    ...tool,
    ...(teacher.suspensionEnabled && isQuestion(tool.name) ? { executionMode: "sequential" } : {}),
    async execute(id, args, signal) {
      signal?.throwIfAborted();
      const handler = Object.hasOwn(handlers, tool.name) ? handlers[tool.name] : undefined;
      if (!handler) throw new Error(`Teacher tool '${tool.name}' has no bound runtime handler.`);
      await onToolExecuting?.(id, tool.name);
      signal?.throwIfAborted();
      return handler(id, args);
    },
  }));

  const agent = new Agent({
    sessionId,
    initialState: {
      systemPrompt: teacher.systemPrefix,
      tools,
      model,
      thinkingLevel: thinkingLevel ?? "off",
      // The SQLite transcript stores only native messages; pi owns the provider transcript.
      messages: toLlmMessages(history) as Message[],
    },
    streamFn,
    toolExecution: teacher.maskEnabled ? "sequential" : "parallel",
    prepareRequest: ({ context }) => {
      const messages = context.messages.filter((message) => message !== injectedTail);
      const hint = lesson.hint;
      hintReply ||= earnedHint();
      const guide =
        hintReply && hint
          ? `\n本轮只给当前题的第 ${hint.level} 级提示。${hint.level === 1 ? "给一个可执行的方向，不列计算步骤。" : hint.level === 2 ? "给一个具体的半步，留下决定性推理和最终答案。" : "请引导学生点击界面上的「看解析」；不要给答案。"} 不调用工具、不收作答、不换题。若仍卡住可继续求助，第 3 级由界面显示「看解析」。`
          : lesson.suspended?.answer !== undefined
            ? `\n请先对这次绑定作答提交 transition_phase（当前阶段填写 checkPassed），不复述锁定答案：${JSON.stringify({ toolCallId: hint?.toolCallId, answer: lesson.suspended.answer, thinking: lastLearner?.thought, confidence: lastLearner?.confidence })}`
            : "";
      const tail = teacher.dynamicTail(lesson) + guide;
      // pi folds later system messages into the first system message on some APIs.
      // This is request-only lesson data, not system instructions or a learner turn.
      injectedTail = tail
        ? { role: "user", content: `[Lesson runtime context]\n${tail}`, timestamp: Date.now() }
        : undefined;
      if (injectedTail) messages.push(injectedTail);
      return { context: { ...context, messages } };
    },
    beforeToolCall: async ({ assistantMessage, toolCall, args }) => {
      if (outputPolicy?.blocks(assistantMessage)) blockedOutput = true;
      if (hintReply || earnedHint()) {
        return {
          block: true,
          reason: "Only safe learner-facing text is allowed in this reply.",
          terminate: true,
        };
      }
      // Public-output quarantine does not own grading. The only call allowed
      // through a quarantined reply is the structured verdict on its bound answer.
      if (
        blockedOutput &&
        !(
          toolCall.name === "transition_phase" &&
          lesson.suspended?.answer !== undefined &&
          typeof (args as { checkPassed?: unknown }).checkPassed === "boolean"
        )
      ) {
        return { block: true, reason: "Learner-facing content was not published." };
      }
      const calls = assistantMessage.content.flatMap((block) =>
        block.type === "toolCall" ? [{ toolCallId: block.id, name: block.name }] : [],
      );
      if (pending && !teacher.maskEnabled) {
        return { block: true, reason: "Wait for the learner's answer.", terminate: true };
      }
      if (!teacher.maskEnabled) return;
      const decision = decideToolCall(
        lesson,
        toolCall.name,
        { calls, currentCallId: toolCall.id, suspendedCallId: pending?.toolCallId },
        args as Record<string, unknown>,
      );
      if (!decision.allowed) return { block: true, reason: decision.message, terminate: !!pending };
    },
    finishTurn: (_turn, signal) =>
      pending || hintReply || blockedOutput || signal?.aborted ? { action: "end" } : undefined,
  });

  return { agent, lesson: () => lesson, pending: () => pending };
}

function isQuestion(name: string): name is PendingQuestion["toolName"] {
  return name === "ask_check" || name === "pose_problem";
}

function result(text: string) {
  return { content: [{ type: "text" as const, text }], details: undefined, terminate: false };
}
