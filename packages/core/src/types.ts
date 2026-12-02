export type LessonPhase = "probe" | "plan" | "teach" | "practice";
export type LessonArm = "S" | "B" | "C";

export type StopReason =
  | "pending"
  | "stop"
  | "length"
  | "toolUse"
  | "error"
  | "aborted"
  | "deferred";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export type ContentBlock =
  | { type: "text"; text: string; textSignature?: string }
  | {
      type: "thinking";
      thinking: string;
      thinkingSignature?: string;
      redacted?: boolean;
    }
  | { type: "image"; data: string; mimeType: string }
  | {
      type: "toolCall";
      id: string;
      name: string;
      arguments: { [key: string]: JsonValue };
      thoughtSignature?: string;
      namespace?: string;
      argumentsError?: string;
    };

export interface UsageRecord {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
    totalFromProvider?: boolean;
  };
  cacheWrite1h?: number;
  reasoning?: number;
  imageOutput?: number;
}

interface MessageBase {
  timestamp: number;
}

export type NativeMessage =
  | (MessageBase & { role: "system"; content: string | { type: "text"; text: string }[] })
  | (MessageBase & {
      role: "user";
      content:
        | string
        | ({ type: "text"; text: string } | Extract<ContentBlock, { type: "image" }>)[];
      thought?: string;
      confidence?: number;
    })
  | (MessageBase & {
      role: "assistant";
      content: ContentBlock[];
      api: string;
      provider: string;
      model: string;
      usage: UsageRecord;
      stopReason: StopReason;
      responseModel?: string;
      responseId?: string;
      providerThinkingLevel?: string;
      thinkingLevel?: string;
      errorMessage?: string;
      rawStopReason?: string;
      endTurn?: boolean;
      durationMs?: number;
    })
  | (MessageBase & {
      role: "toolResult";
      toolCallId: string;
      toolName: string;
      content: ({ type: "text"; text: string } | Extract<ContentBlock, { type: "image" }>)[];
      details?: unknown;
      usage?: UsageRecord;
      isError: boolean;
      durationMs?: number;
    });

export interface SessionRecord {
  sessionId: string;
  createdAt: number;
  updatedAt: number;
  phase: LessonPhase;
  committedKey: string | null;
  status: "active" | "completed" | "aborted";
}

export interface PersistedMessage {
  sessionId: string;
  seq: number;
  messageId: string;
  message: NativeMessage;
}
