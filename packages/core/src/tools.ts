import { StringEnum } from "@earendil-works/pi-ai/utils/string-enum";
import type { ContentBlock, PersistedMessage } from "./types.js";

type StaticTool = {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly executionMode?: "sequential";
  readonly parameters: object;
};

type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer Item)[]
    ? readonly DeepReadonly<Item>[]
    : T extends object
      ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
      : T;

function deepFreeze<T>(value: T): DeepReadonly<T> {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value as DeepReadonly<T>;
}

const toolDefinitions = [
  {
    name: "ask_check",
    label: "Ask a check question",
    description: "Ask the learner to check a core concept.",
    executionMode: "sequential",
    parameters: {
      type: "object",
      properties: {
        nodeId: { type: "string" },
        questionType: StringEnum(["diagnostic", "retrieval", "transfer"] as const),
        stem: { type: "string" },
        committedKey: { type: "string" },
        misconceptionTargets: { type: "array", items: { type: "string" } },
      },
      required: ["nodeId", "questionType", "stem", "committedKey", "misconceptionTargets"],
      additionalProperties: false,
    },
  },
  {
    name: "ask_rule",
    label: "Invite the learner to state the rule",
    description:
      "In teach, ask for the learner's own rule about the core node you have just worked on. Call on its own, with no public prose in that message. Runtime supplies the question and waits for the next learner turn.",
    executionMode: "sequential",
    parameters: {
      type: "object",
      properties: { nodeId: { type: "string" } },
      required: ["nodeId"],
      additionalProperties: false,
    },
  },
  {
    name: "calc_verify",
    label: "Verify a calculation",
    description: "Check a numeric arithmetic expression against a numeric result (without units).",
    parameters: {
      type: "object",
      properties: { expression: { type: "string" }, expected: { type: "string" } },
      required: ["expression", "expected"],
      additionalProperties: false,
    },
  },
  {
    name: "plan_init",
    label: "Initialize lesson plan",
    description: "Set a dependency graph for the lesson.",
    parameters: {
      type: "object",
      properties: {
        nodes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              nodeId: { type: "string" },
              objective: { type: "string" },
              core: { type: "boolean" },
            },
            required: ["nodeId", "objective", "core"],
            additionalProperties: false,
          },
        },
        edges: {
          type: "array",
          items: {
            type: "object",
            properties: { from: { type: "string" }, to: { type: "string" } },
            required: ["from", "to"],
            additionalProperties: false,
          },
        },
      },
      required: ["nodes", "edges"],
      additionalProperties: false,
    },
  },
  {
    name: "pose_problem",
    label: "Pose a transfer problem",
    description: "Pose a problem and suspend until the learner answers.",
    executionMode: "sequential",
    parameters: {
      type: "object",
      properties: {
        nodeId: { type: "string" },
        transferContext: { type: "string" },
        rubric: { type: "string" },
        committedKey: { type: "string" },
      },
      required: ["nodeId", "transferContext", "rubric", "committedKey"],
      additionalProperties: false,
    },
  },
  {
    name: "transition_phase",
    label: "Transition lesson phase",
    description:
      "Move to the next lesson phase. After an ask_check answer, compare it to the original question and key, then submit checkPassed. After ask_rule, submit ruleExpressed on phase teach: true only if the latest learner response actually states a reusable, sound rule for that node; false if missing, mistaken or off-topic. Use the current phase to record a decision without advancing.",
    parameters: {
      type: "object",
      properties: {
        phase: StringEnum(["probe", "plan", "teach", "practice"] as const),
        checkPassed: { type: "boolean" },
        ruleExpressed: { type: "boolean" },
      },
      required: ["phase"],
      additionalProperties: false,
    },
  },
  {
    name: "update_board",
    label: "Update lesson board",
    description:
      "Publish the learner-facing rule, summary or board after a rule answer is accepted.",
    parameters: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
      additionalProperties: false,
    },
  },
] satisfies readonly StaticTool[];

type ToolVisibility = {
  readonly textField?: string;
  readonly xrayFields?: readonly string[];
  readonly showResult?: boolean;
};

const toolVisibility: Readonly<Record<string, ToolVisibility | undefined>> = deepFreeze({
  ask_check: { textField: "stem", xrayFields: ["nodeId", "questionType", "misconceptionTargets"] },
  calc_verify: { xrayFields: ["expression"] },
  pose_problem: { textField: "transferContext" },
  update_board: { textField: "text", showResult: true },
});

export const RULE_QUESTION = "用你自己的话说说：下次遇到刚才那类情况，你会依据什么来判断？";

export function getToolVisibility(name: string): ToolVisibility | undefined {
  return Object.hasOwn(toolVisibility, name) ? toolVisibility[name] : undefined;
}

export function failedToolCalls(records: readonly PersistedMessage[]): Set<string> {
  return new Set(
    records.flatMap(({ message }) =>
      message.role === "toolResult" && message.isError ? [message.toolCallId] : [],
    ),
  );
}

export function visibleToolText(
  block: ContentBlock,
  failed?: ReadonlySet<string>,
): string | undefined {
  if (block.type !== "toolCall" || block.argumentsError || failed?.has(block.id)) return undefined;
  if (block.name === "ask_rule") return RULE_QUESTION;
  const field = getToolVisibility(block.name)?.textField;
  const value = field === undefined ? undefined : block.arguments[field];
  return typeof value === "string" ? value : undefined;
}

export const staticTools: readonly StaticTool[] = deepFreeze(toolDefinitions);

export const toolNames = Object.freeze(staticTools.map((tool) => tool.name));

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => compareStrings(left, right))
        .map(([key, child]) => [key, canonicalize(child)]),
    );
  }
  return value;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Stable FNV-1a 64-bit hash over canonical tool schemas and the static prompt prefix. */
export function hashStaticPrefix(prefix: string, tools: readonly unknown[] = staticTools): string {
  const input = JSON.stringify(canonicalize({ tools, prefix })) ?? "undefined";
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    hash = BigInt.asUintN(64, (hash ^ BigInt(code & 0xff)) * 0x100000001b3n);
    if (code > 0xff) hash = BigInt.asUintN(64, (hash ^ BigInt(code >>> 8)) * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, "0");
}
