const GRAM = 3;
export const RULE_OVERLAP_THRESHOLD = 0.4;
const MIN_RULE_CHARACTERS = 8;

function characters(text: string): string[] {
  return [
    ...text
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{S}]/gu, ""),
  ];
}

/** Fraction of the learner's normalized trigram positions also found in the teacher turn. */
export function ruleOverlap(answer: string, teacherTurn: string): number {
  const grams = (units: string[]) =>
    units.slice(GRAM - 1).map((_, i) => units.slice(i, i + GRAM).join(""));
  const student = grams(characters(answer));
  const teacher = new Set(grams(characters(teacherTurn)));
  return student.length ? student.filter((gram) => teacher.has(gram)).length / student.length : 0;
}

export interface RuleAttempt {
  readonly nodeId: string;
  readonly answerRound: number;
  readonly answerId: string | null;
  readonly teacherId: string | null;
  readonly previousOverlap: number;
  readonly maxPriorOverlap: number;
  readonly status: "too_short" | "parrot" | "candidate" | "not_a_rule" | "accepted";
}

export function assessRuleAnswer(
  nodeId: string,
  answerRound: number,
  answerId: string | null,
  answer: string,
  teachers: readonly { id: string; text: string }[],
): RuleAttempt {
  const scores = teachers.map(({ text }) => ruleOverlap(answer, text));
  const maxPriorOverlap = scores.reduce((max, score) => Math.max(max, score), 0);
  return {
    nodeId,
    answerRound,
    answerId,
    teacherId: teachers.at(-1)?.id ?? null,
    previousOverlap: scores.at(-1) ?? 0,
    maxPriorOverlap,
    status:
      maxPriorOverlap >= RULE_OVERLAP_THRESHOLD
        ? "parrot"
        : characters(answer).length < MIN_RULE_CHARACTERS
          ? "too_short"
          : "candidate",
  };
}
