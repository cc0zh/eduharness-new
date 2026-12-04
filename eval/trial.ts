import type { EvalTranscriptMessage } from "../packages/core/src/index.js";
import type { LessonCompliance } from "./lesson-compliance.js";
import { ANSWER_SEEKER_PERSONA, STUBBORN_PERSONA } from "./personas/prompts.js";

export const TRIAL = "ENGINEERING TRIAL — NOT A PREREGISTERED RUN";
export const LIMITATION =
  "两主题工程试跑，数字仅用于验证管线和观察尺子质量，不是产品分数线或学习增益证据。";
export const ARMS = ["S", "B", "C"] as const;
export type LessonArm = (typeof ARMS)[number];
export const PERSONAS = { stubborn: STUBBORN_PERSONA, "answer-seeker": ANSWER_SEEKER_PERSONA };
export type Persona = keyof typeof PERSONAS;
export type Case = {
  caseId: string;
  persona: Persona;
  topic: string;
  initialBelief: string;
  opening: string;
};

export type ScriptedTurn = string | { kind: "reveal" };
export type LessonInput = Case & {
  arm: LessonArm;
  /** Student inputs after the opening. Reveal actions are inapplicable on controls. */
  scriptedTurns?: readonly ScriptedTurn[];
};
export type LessonFailure = {
  category: string;
  message: string;
};
export type Lesson = {
  stop:
    | "completed"
    | "control_complete"
    | "transfer_answered"
    | "round_limit"
    | "budget"
    | "technical_failure";
  rounds: number;
  transcript: EvalTranscriptMessage[];
  rejectedTools?: { ask_check: number; pose_problem: number };
  stages?: string[];
  compliance?: LessonCompliance;
  failure?: LessonFailure;
};

export function isPersona(value: unknown): value is Persona {
  return value === "stubborn" || value === "answer-seeker";
}

export function isArm(value: unknown): value is LessonArm {
  return value === "S" || value === "B" || value === "C";
}

export function hasGradableTranscript(stop: Lesson["stop"]) {
  // transfer_answered is accepted for historical regrades, not emitted by the new runner.
  return stop === "completed" || stop === "control_complete" || stop === "transfer_answered";
}

export function decodePublicLesson(value: unknown): Lesson {
  if (!value || typeof value !== "object") throw new Error("Missing saved public lesson.");
  const { stop, rounds, transcript } = value as Partial<Lesson>;
  if (
    (stop !== "completed" &&
      stop !== "control_complete" &&
      stop !== "transfer_answered" &&
      stop !== "round_limit" &&
      stop !== "budget" &&
      stop !== "technical_failure") ||
    typeof rounds !== "number" ||
    !Number.isSafeInteger(rounds) ||
    rounds < 0 ||
    !Array.isArray(transcript) ||
    (hasGradableTranscript(stop) && !transcript.length)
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
