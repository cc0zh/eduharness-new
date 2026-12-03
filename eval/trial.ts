import type { EvalTranscriptMessage, LessonArm, RuleAttempt } from "../packages/core/src/index.js";
import { ANSWER_SEEKER_PERSONA, STUBBORN_PERSONA } from "./personas/prompts.js";

export const TRIAL = "ENGINEERING TRIAL — NOT A PREREGISTERED RUN";
export const LIMITATION =
  "两主题、计划六节课，不能证明任何实验结论；数字仅用于验证管线和观察尺子质量。";
export const ARMS = ["S", "B", "C"] as const;
export const PERSONAS = { stubborn: STUBBORN_PERSONA, "answer-seeker": ANSWER_SEEKER_PERSONA };
export type Persona = keyof typeof PERSONAS;
export type Case = {
  caseId: string;
  persona: Persona;
  topic: string;
  initialBelief: string;
  opening: string;
};

export type LessonInput = Case & { arm: LessonArm };
export type Lesson = {
  stop: "transfer_answered" | "round_limit" | "budget" | "technical_failure";
  rounds: number;
  transcript: EvalTranscriptMessage[];
  rejectedTools?: { ask_check: number; pose_problem: number; ask_rule: number };
  stages?: string[];
  ruleAttempts?: readonly RuleAttempt[];
  ruleGateDenials?: number;
  transferQuestionId?: string;
  transferAnswerId?: string;
};

export function isPersona(value: unknown): value is Persona {
  return value === "stubborn" || value === "answer-seeker";
}

export function isArm(value: unknown): value is LessonArm {
  return value === "S" || value === "B" || value === "C";
}

export function decodePublicLesson(value: unknown): Lesson {
  if (!value || typeof value !== "object") throw new Error("Missing saved public lesson.");
  const { stop, rounds, transcript } = value as Partial<Lesson>;
  if (
    (stop !== "transfer_answered" &&
      stop !== "round_limit" &&
      stop !== "budget" &&
      stop !== "technical_failure") ||
    typeof rounds !== "number" ||
    !Number.isSafeInteger(rounds) ||
    rounds < 0 ||
    !Array.isArray(transcript) ||
    (stop === "transfer_answered" && !transcript.length)
  )
    throw new Error("Invalid saved public lesson.");
  return {
    stop,
    rounds,
    transcript: transcript.map((message, index) => {
      if (
        !message ||
        message.id !== String(index + 1) ||
        message.role !== (index % 2 === 0 ? "learner" : "teacher") ||
        typeof message.text !== "string"
      ) {
        throw new Error("Invalid saved public transcript.");
      }
      const { id, role, text } = message;
      return { id, role, text };
    }),
  };
}

export function trialInput(vars: Record<string, unknown>, arm: unknown): LessonInput {
  const { caseId, persona, topic, initialBelief, opening } = vars;
  if (
    !isArm(arm) ||
    !isPersona(persona) ||
    typeof caseId !== "string" ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(caseId) ||
    typeof topic !== "string" ||
    !topic.trim() ||
    typeof initialBelief !== "string" ||
    !initialBelief.trim() ||
    typeof opening !== "string" ||
    !opening.trim()
  )
    throw new Error("Invalid engineering trial case or arm.");
  return { arm, caseId, persona, topic, initialBelief, opening };
}

export const citationId = ({ id }: EvalTranscriptMessage) => `#${id}`;
