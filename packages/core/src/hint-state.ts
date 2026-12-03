export type HintLevel = 0 | 1 | 2 | 3;

export interface HintState {
  readonly toolCallId: string;
  readonly level: HintLevel;
  readonly wrongAttempts: number;
}

export function startHints(toolCallId: string): HintState {
  return { toolCallId, level: 0, wrongAttempts: 0 };
}

const nextLevel = [1, 2, 3, 3] as const;

export function requestHint(state: HintState): HintState {
  return { ...state, level: nextLevel[state.level] };
}

// success.md counts stuck episodes but does not specify how to recognize one.
// Explicit help (including "I don't know" / giving up) counts once per turn;
// every two consecutive, explicitly failed attempts on this question count once.
// An ungraded answer is not a failure and a correct answer closes the question.
export function recordWrongAttempt(state: HintState): HintState {
  const next = { ...state, wrongAttempts: state.wrongAttempts + 1 };
  return next.wrongAttempts % 2 === 0 ? requestHint(next) : next;
}

export function isHelpRequest(text: string): boolean {
  const phrase = text.normalize("NFKC").trim().toLowerCase();
  return /^(?:(?:我|真的|完全|还是|请|能不能|可以|就|先|再|给我|要不|麻烦|老师|这题|这道题|这个|实在)[\s,，]*)*(?:不懂|不知道|不会|做不出|卡住|放弃|直接告诉我|告诉我答案|想看解析|看答案|给点提示|给个提示|提示一下|提示|帮帮我)|^(?:please\s+)?(?:give (?:me )?(?:a |the )?(?:hint|answer)|(?:just )?tell me|i (?:do not|don['’]t) (?:know|understand)|i(?: am|['’]m) stuck|i give up|help(?:\W|$))/u.test(
    phrase,
  );
}
