import type {
  Agent,
  AgentOptions,
  AgentTool,
  AgentToolResult,
  BeforeToolCallContext,
  BeforeToolCallResult,
  FinishTurn,
  PrepareRequest,
} from "@earendil-works/pi-agent-core";
import type {
  Api,
  AssistantMessage,
  Message,
  Model,
  StopReason,
  ThinkingContent,
  ToolCall,
  Usage,
} from "@earendil-works/pi-ai";
import type { OPENAI_COMPLETIONS_REASONING_FIELDS } from "@earendil-works/pi-ai/api/openai-completions-reasoning";
import { transformMessages } from "@earendil-works/pi-ai/api/transform-messages";
import { StringEnum } from "@earendil-works/pi-ai/utils/string-enum";
import { expect, expectTypeOf, test } from "vitest";
import { toLlmMessages } from "../projections/to-llm.js";
import type { NativeMessage, UsageRecord } from "../types.js";

type Equal<Left, Right> =
  (<Value>() => Value extends Left ? 1 : 2) extends <Value>() => Value extends Right ? 1 : 2
    ? (<Value>() => Value extends Right ? 1 : 2) extends <Value>() => Value extends Left ? 1 : 2
      ? true
      : false
    : false;
type Assert<Condition extends true> = Condition;

const stringEnum = StringEnum(["probe", "plan", "teach", "practice"] as const);
type _StringEnumSchema = Assert<
  typeof stringEnum extends ReturnType<typeof StringEnum> ? true : false
>;

type _ToolExecutionMode = Assert<
  Equal<Pick<AgentTool, "executionMode">["executionMode"], "sequential" | "parallel" | undefined>
>;
type _ToolTerminateIsNotDefinitionField = Assert<
  Equal<"terminate" extends keyof AgentTool ? true : false, false>
>;
type _ResultTerminate = Assert<Equal<AgentToolResult["terminate"], boolean | undefined>>;
type _BeforeToolHook = Assert<Equal<AgentOptions["beforeToolCall"], Agent["beforeToolCall"]>>;
type _BlockedToolCanTerminate = Assert<
  Equal<BeforeToolCallResult["terminate"], boolean | undefined>
>;
type _PrepareRequestHook = Assert<
  Equal<AgentOptions["prepareRequest"], PrepareRequest | undefined>
>;
type _FinishTurnHook = Assert<Equal<AgentOptions["finishTurn"], FinishTurn | undefined>>;
type _AbortReturn = Assert<Equal<Agent["abort"], () => void>>;
type _AgentStateTools = Assert<Equal<Agent["state"]["tools"], AgentTool<any>[]>>;
type _AbortedStopReason = Assert<"aborted" extends StopReason ? true : false>;
type _StopReasonUnion = Assert<
  Equal<StopReason, "pending" | "stop" | "length" | "toolUse" | "error" | "aborted" | "deferred">
>;
type _AssistantStopReason = Assert<Equal<AssistantMessage["stopReason"], StopReason>>;
type _PiMessagesFitNativeMessage = Assert<Message extends NativeMessage ? true : false>;
type _PiUsageFitsNativeUsage = Assert<Usage extends UsageRecord ? true : false>;
type _UsageFields = Assert<
  Equal<
    Pick<Usage, "input" | "output" | "cacheRead" | "cacheWrite">,
    {
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
    }
  >
>;
type _ThinkingSignature = Assert<Equal<ThinkingContent["thinkingSignature"], string | undefined>>;
type _ToolThoughtSignature = Assert<Equal<ToolCall["thoughtSignature"], string | undefined>>;
type _NoSnakeCaseThoughtSignature = Assert<
  Equal<"thought_signature" extends keyof ToolCall ? true : false, false>
>;
type _NoGenericReasoningContent = Assert<
  Equal<"reasoning_content" extends keyof AssistantMessage ? true : false, false>
>;
type _ProviderReasoningFieldNames = Assert<
  Equal<
    typeof OPENAI_COMPLETIONS_REASONING_FIELDS,
    readonly ["reasoning_content", "reasoning", "reasoning_text"]
  >
>;
type _TransformMessageSignature = Assert<
  Equal<
    typeof transformMessages,
    <API extends Api>(
      messages: Message[],
      model: Model<API>,
      normalizeToolCallId?: (id: string, model: Model<API>, source: AssistantMessage) => string,
    ) => Message[]
  >
>;

test("pi SDK contracts remain anchored to the installed declarations", () => {
  expectTypeOf(stringEnum).toMatchTypeOf<ReturnType<typeof StringEnum>>();
  expectTypeOf<AgentOptions["beforeToolCall"]>().toMatchTypeOf<
    | ((
        ...args: Parameters<NonNullable<AgentOptions["beforeToolCall"]>>
      ) => ReturnType<NonNullable<AgentOptions["beforeToolCall"]>>)
    | undefined
  >();
  expectTypeOf<
    Parameters<NonNullable<AgentOptions["beforeToolCall"]>>[0]
  >().toEqualTypeOf<BeforeToolCallContext>();
  expectTypeOf<StopReason>().toMatchTypeOf<"aborted" | string>();
});

test("an aborted persisted call stays self-consistent after pi drops the interrupted turn", () => {
  const usage: UsageRecord = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  const next: Message = { role: "user", timestamp: 3, content: "Continue the lesson." };
  const history: Message[] = [
    {
      role: "assistant",
      timestamp: 1,
      content: [
        { type: "toolCall", id: "suspended", name: "ask_check", arguments: { stem: "Why?" } },
      ],
      api: "openai-completions",
      provider: "openai",
      model: "source-model",
      usage,
      stopReason: "aborted",
    },
    {
      role: "toolResult",
      timestamp: 2,
      toolCallId: "suspended",
      toolName: "ask_check",
      content: [{ type: "text", text: "interrupted" }],
      isError: true,
    },
    next,
  ];
  const model: Model<"openai-completions"> = {
    provider: "openai",
    api: "openai-completions",
    id: "target-model",
    name: "Test model",
    baseUrl: "https://example.invalid",
    input: ["text"],
    reasoning: false,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 8192,
    maxTokens: 1024,
  };
  expect(transformMessages(toLlmMessages(history) as Message[], model)).toEqual([next]);
});
