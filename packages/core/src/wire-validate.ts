type WireRecord = Record<string, unknown>;

export class UnsupportedWireFamilyError extends Error {
  constructor(family: string) {
    super(
      `Unsupported wire family '${family}'. Supported families: anthropic, openai, deepseek, google/gemini.`,
    );
    this.name = "UnsupportedWireFamilyError";
  }
}

type WireFamily = "anthropic" | "openai" | "deepseek" | "google";

function record(value: unknown): WireRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as WireRecord)
    : undefined;
}

function array(value: unknown): WireRecord[] {
  return Array.isArray(value)
    ? value.map(record).filter((item): item is WireRecord => item !== undefined)
    : [];
}

function familyOf(value: string): WireFamily {
  const provider = value.toLowerCase().split(/[/:]/, 1)[0] ?? "";
  if (provider === "anthropic" || provider === "anthropic-messages") return "anthropic";
  if (provider === "openai" || provider === "openai-completions") return "openai";
  if (provider === "deepseek") return "deepseek";
  if (["google", "google-vertex", "google-generative-ai", "gemini"].includes(provider))
    return "google";
  throw new UnsupportedWireFamilyError(value);
}

function idOf(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function anthropicIssues(rows: readonly WireRecord[]): string[] {
  const issues: string[] = [];
  const consumedUsers = new Set<number>();
  const seenCallIds = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const message = rows[i];
    if (message?.role !== "assistant") continue;
    const calls = array(message.content).filter((block) => block.type === "tool_use");
    if (calls.length === 0) continue;
    const ids = new Set<string>();
    for (const call of calls) {
      const id = idOf(call.id);
      if (!id) issues.push(`message ${i}: Anthropic tool_use requires a non-empty id`);
      else if (ids.has(id) || seenCallIds.has(id))
        issues.push(`message ${i}: duplicate Anthropic tool_use id '${id}'`);
      else ids.add(id);
      if (id) seenCallIds.add(id);
    }
    const next = rows[i + 1];
    if (next?.role !== "user") {
      issues.push(
        `message ${i}: Anthropic tool_result must immediately follow tool_use in a user message`,
      );
      continue;
    }
    consumedUsers.add(i + 1);
    const results = array(next.content).filter((block) => block.type === "tool_result");
    const resultIds = new Set<string>();
    if (results.length !== calls.length)
      issues.push(`message ${i + 1}: Anthropic tool_result count does not match tool_use count`);
    for (const result of results) {
      const id = idOf(result.tool_use_id);
      if (!id || !ids.has(id)) issues.push(`message ${i + 1}: orphan Anthropic tool_result`);
      else if (resultIds.has(id))
        issues.push(`message ${i + 1}: duplicate Anthropic tool_result id '${id}'`);
      else resultIds.add(id);
    }
    for (const id of ids)
      if (!resultIds.has(id))
        issues.push(`message ${i}: missing Anthropic tool_result for '${id}'`);
  }
  for (let i = 0; i < rows.length; i++) {
    const message = rows[i];
    if (message?.role !== "user" || consumedUsers.has(i)) continue;
    if (array(message.content).some((block) => block.type === "tool_result"))
      issues.push(
        `message ${i}: orphan Anthropic tool_result without immediately preceding tool_use`,
      );
  }
  return issues;
}

function openAiIssues(rows: readonly WireRecord[], deepseek: boolean): string[] {
  const issues: string[] = [];
  const consumedTools = new Set<number>();
  const seenCallIds = new Set<string>();
  let callBatchSeenInTurn = false;
  for (let i = 0; i < rows.length; i++) {
    const message = rows[i];
    if (!message) continue;
    if (message.role === "user") {
      callBatchSeenInTurn = false;
      continue;
    }
    if (message.role !== "assistant") continue;
    if (deepseek && typeof message.reasoning_content !== "string")
      issues.push(`message ${i}: missing DeepSeek reasoning_content`);
    const calls = array(message.tool_calls);
    if (calls.length === 0) continue;
    if (deepseek && callBatchSeenInTurn)
      issues.push(`message ${i}: unaggregated DeepSeek multi-call response within one user turn`);
    callBatchSeenInTurn = true;
    const ids = new Set<string>();
    for (const call of calls) {
      const id = idOf(call.id);
      if (!id) issues.push(`message ${i}: OpenAI tool_call requires a non-empty id`);
      else if (ids.has(id) || seenCallIds.has(id))
        issues.push(`message ${i}: duplicate OpenAI tool_call id '${id}'`);
      else ids.add(id);
      if (id) seenCallIds.add(id);
    }
    const resultIds = new Set<string>();
    for (let offset = 1; offset <= calls.length; offset++) {
      const resultIndex = i + offset;
      const result = rows[resultIndex];
      if (result?.role !== "tool") break;
      consumedTools.add(resultIndex);
      const id = idOf(result.tool_call_id);
      if (!id || !ids.has(id)) issues.push(`message ${resultIndex}: orphan OpenAI tool message`);
      else if (resultIds.has(id))
        issues.push(`message ${resultIndex}: duplicate OpenAI tool response id '${id}'`);
      else resultIds.add(id);
    }
    if (resultIds.size !== calls.length)
      issues.push(
        `message ${i}: OpenAI tool responses must immediately follow and match tool_calls`,
      );
  }
  for (let i = 0; i < rows.length; i++) {
    if (rows[i]?.role === "tool" && !consumedTools.has(i))
      issues.push(
        `message ${i}: orphan OpenAI tool message without immediately preceding tool_calls`,
      );
  }
  return issues;
}

interface GoogleCall {
  readonly id?: string;
  readonly name?: string;
}

function googleCalls(message: WireRecord): GoogleCall[] {
  return array(message.parts)
    .filter((part) => record(part.functionCall) !== undefined)
    .map((part) => {
      const call = record(part.functionCall);
      return { id: idOf(call?.id), name: typeof call?.name === "string" ? call.name : undefined };
    });
}

function googleResponses(message: WireRecord): GoogleCall[] {
  return array(message.parts)
    .filter((part) => record(part.functionResponse) !== undefined)
    .map((part) => {
      const response = record(part.functionResponse);
      return {
        id: idOf(response?.id),
        name: typeof response?.name === "string" ? response.name : undefined,
      };
    });
}

function googleIssues(rows: readonly WireRecord[]): string[] {
  const issues: string[] = [];
  const consumedUsers = new Set<number>();
  const seenCallIds = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const message = rows[i];
    if (!message) continue;
    if (message.role === "model") {
      const calls = googleCalls(message);
      if (calls.length === 0) continue;
      const next = rows[i + 1];
      if (next?.role !== "user") {
        issues.push(
          `message ${i}: Google functionResponse parts must immediately follow functionCall parts in a user message`,
        );
        continue;
      }
      consumedUsers.add(i + 1);
      const responses = googleResponses(next);
      if (responses.length !== calls.length)
        issues.push(
          `message ${i + 1}: Google functionResponse count does not match functionCall count`,
        );
      const responseIds = new Set<string>();
      const responseNames = new Map<string, number>();
      for (const response of responses) {
        if (response.id) {
          if (responseIds.has(response.id))
            issues.push(`message ${i + 1}: duplicate Google functionResponse id '${response.id}'`);
          responseIds.add(response.id);
        }
        if (response.name)
          responseNames.set(response.name, (responseNames.get(response.name) ?? 0) + 1);
      }
      const callNames = new Map<string, number>();
      for (const call of calls) {
        if (call.id) {
          if (seenCallIds.has(call.id))
            issues.push(`message ${i}: duplicate Google functionCall id '${call.id}'`);
          seenCallIds.add(call.id);
          if (!responseIds.has(call.id))
            issues.push(`message ${i}: missing Google functionResponse for '${call.id}'`);
        } else if (call.name) callNames.set(call.name, (callNames.get(call.name) ?? 0) + 1);
      }
      for (const [name, count] of callNames)
        if ((responseNames.get(name) ?? 0) < count)
          issues.push(`message ${i}: missing Google functionResponse for '${name}'`);
      for (const response of responses) {
        const matched = calls.find((call) =>
          response.id ? call.id === response.id : call.name === response.name,
        );
        if (!matched || (matched.name && response.name && matched.name !== response.name))
          issues.push(`message ${i + 1}: orphan or mismatched Google functionResponse`);
      }
    }
  }
  for (let i = 0; i < rows.length; i++) {
    const message = rows[i];
    if (message?.role === "user" && !consumedUsers.has(i) && googleResponses(message).length > 0)
      issues.push(
        `message ${i}: orphan Google functionResponse without immediately preceding functionCall`,
      );
    if (message?.role === "model" && rows[i - 1]?.role === "model")
      issues.push(`message ${i}: adjacent Google model messages`);
  }
  return issues;
}

/** Validate provider request messages against their actual serialized wire shapes. */
export function validateWireMessages(messages: readonly unknown[], family: string): string[] {
  const wireFamily = familyOf(family);
  const rows = messages.map((message) => record(message) ?? {});
  switch (wireFamily) {
    case "anthropic":
      return anthropicIssues(rows);
    case "openai":
      return openAiIssues(rows, false);
    case "deepseek":
      return openAiIssues(rows, true);
    case "google":
      return googleIssues(rows);
  }
}
