import { createModels } from "@earendil-works/pi-ai";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import type { ServerRuntime } from "./agent-runtime.js";
import { buildTeacherConfig } from "./teacher/index.js";

export const TEACHER_MAX_TOKENS = 2048;

export function loadDeepSeekKey() {
  const envFile = process.env.EDUHARNESS_ENV_FILE ?? ".env";
  try {
    process.loadEnvFile(envFile);
  } catch (error) {
    if (process.env.EDUHARNESS_ENV_FILE || (error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
  return process.env.DEEPSEEK_API_KEY?.trim();
}

export function deepSeek() {
  const models = createModels();
  models.setProvider(deepseekProvider());
  const model = models.getModel("deepseek", "deepseek-flash");
  if (!model) throw new Error("deepseek-flash is missing from the pi-ai registry.");
  return { models, model };
}

export function deepSeekTeacher(
  apiKey: string,
  { models, model } = deepSeek(),
  streamFn: ServerRuntime["streamFn"] = (selected, context, options) =>
    models.streamSimple(selected, context, {
      ...options,
      apiKey,
      maxTokens: TEACHER_MAX_TOKENS,
      maxRetries: 0,
      timeoutMs: 30_000,
    }),
): ServerRuntime {
  const teacher = buildTeacherConfig("S");
  return {
    model,
    streamFn,
    thinkingLevel: "low",
    teacher(arm) {
      if (arm !== "S") throw new Error("The DeepSeek teacher only runs the S arm.");
      return teacher;
    },
  };
}
