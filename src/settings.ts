import { TOOL_CALL_STYLES, type ToolCallStyle } from "./model/profile";

export type Environment = Record<string, string | undefined>;

export const EFFORTS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
export type Effort = (typeof EFFORTS)[number];

/** How the model writes. What is not set is up to the provider. */
export type ModelSettings = {
  reasoning?: Effort;
  temperature?: number;
  topP?: number;
  topK?: number;
  presencePenalty?: number;
  frequencyPenalty?: number;
  seed?: number;
  stopSequences?: string[];
};

type NumberRange = {
  fallback?: number;
  min: number;
  max?: number;
  whole?: boolean;
};

export type Setting = {
  about: string;
  /** Values that the menu offers. */
  suggestions: readonly string[];
  /** Only for numbers. */
  range?: NumberRange;
};

const whole = (min: number, fallback?: number): NumberRange => ({
  min,
  fallback,
  whole: true,
});

/**
 * Everything that can be tuned, in .env, for an agent, or with /settings. The
 * environment variable has the same name in capitals.
 */
export const SETTINGS = {
  effort: {
    about: "how much the model thinks before it answers",
    suggestions: EFFORTS,
  },
  temperature: {
    about: "low is focused, high is varied",
    suggestions: ["0", "0.3", "0.7", "1"],
    range: { min: 0, max: 2 },
  },
  top_p: {
    about: "only consider the most likely words, up to this total probability",
    suggestions: ["0.5", "0.9", "0.95", "1"],
    range: { min: 0, max: 1 },
  },
  top_k: {
    about: "only consider this many of the most likely words",
    suggestions: ["1", "20", "40", "100"],
    range: whole(1),
  },
  max_tokens: {
    about: "longest single reply, in tokens",
    suggestions: ["4000", "16000", "32000", "64000"],
    range: whole(1),
  },
  presence_penalty: {
    about: "above 0 favors new topics",
    suggestions: ["0", "0.5", "1"],
    range: { min: -2, max: 2 },
  },
  frequency_penalty: {
    about: "above 0 avoids repeating words",
    suggestions: ["0", "0.5", "1"],
    range: { min: -2, max: 2 },
  },
  seed: {
    about: "the same number gives similar answers again, where supported",
    suggestions: ["1", "42"],
    range: whole(0),
  },
  stop_sequences: {
    about: "texts that end a reply, separated by commas",
    suggestions: [],
  },
  context_tokens: {
    about: "the model's context window, if it is not found out correctly",
    suggestions: ["16000", "32000", "128000", "200000"],
    range: whole(4_000),
  },
  tool_calls: {
    about: "text also runs tool calls that the model writes into its reply",
    suggestions: TOOL_CALL_STYLES,
  },
  max_agent_steps: {
    about: "most steps for one message",
    suggestions: ["20", "50", "100", "200"],
    range: whole(1, 50),
  },
  max_turn_tokens: {
    about: "most tokens for one message or goal, with all agents",
    suggestions: ["500000", "1000000", "5000000", "20000000"],
    range: whole(1, 5_000_000),
  },
  max_turn_cost: {
    about: "most dollars for one message or goal, with all agents",
    suggestions: ["0.5", "1", "5", "20"],
    range: { min: 0.01 },
  },
  max_day_cost: {
    about: "most dollars for one day, with all conversations and tasks",
    suggestions: ["1", "5", "20", "50"],
    range: { min: 0.01 },
  },
  reuse_minutes: {
    about: "age up to which known results are used again, 0 to run everything",
    suggestions: ["0", "60", "1440"],
    range: whole(0, 1_440),
  },
  max_history_chars: {
    about: "length at which older messages are summarized",
    suggestions: ["100000", "300000", "1000000"],
    range: whole(1, 300_000),
  },
  max_history_messages: {
    about: "number of messages at which older ones are summarized",
    suggestions: ["100", "400", "1000"],
    range: whole(1, 400),
  },
  max_visible_tools: {
    about:
      "number of MCP and plugin tools above which they are found on demand",
    suggestions: ["20", "40", "100"],
    range: whole(1, 40),
  },
  request_timeout_ms: {
    about: "longest wait without any data from the model",
    suggestions: ["60000", "300000", "600000"],
    range: whole(1, 300_000),
  },
  max_retries: {
    about: "new attempts after a temporary failure",
    suggestions: ["0", "3", "5"],
    range: whole(0, 3),
  },
  tool_timeout_ms: {
    about: "longest time for one tool call",
    suggestions: ["30000", "120000", "600000"],
    range: whole(1, 30_000),
  },
  check_timeout_ms: {
    about: "longest time for one check of the project, 0 for no checks",
    suggestions: ["0", "120000", "600000"],
    range: whole(0, 120_000),
  },
  max_tool_concurrency: {
    about: "tool calls that run at the same time",
    suggestions: ["1", "4", "8"],
    range: whole(1, 4),
  },
  max_tool_calls_per_step: {
    about: "most tool calls in one step",
    suggestions: ["8", "16", "32"],
    range: whole(1, 16),
  },
} as const satisfies Record<string, Setting>;

export type SettingName = keyof typeof SETTINGS;

export const SETTING_NAMES = Object.keys(SETTINGS) as SettingName[];
export const isSettingName = (name: string): name is SettingName =>
  Object.hasOwn(SETTINGS, name);
export const settingInfo = (name: SettingName): Setting => SETTINGS[name];
export const variableOf = (name: SettingName): string => name.toUpperCase();

export const readVariable = (
  env: Environment,
  variable: string,
): string | undefined => env[variable]?.trim() || undefined;

/** The number that is set, or its default. Throws if it cannot be used. */
export function numberSetting(
  env: Environment,
  name: SettingName,
): number | undefined {
  const { range } = settingInfo(name);
  if (!range) throw new Error(`${name} is not a number.`);
  const { fallback, min, max, whole } = range;
  const text = readVariable(env, variableOf(name));
  if (text === undefined) return fallback;
  const value = Number(text);
  const isValid = whole ? Number.isSafeInteger(value) : Number.isFinite(value);
  if (!isValid || value < min || (max !== undefined && value > max)) {
    const kind = whole ? "an integer" : "a number";
    throw new Error(
      max === undefined
        ? `${variableOf(name)} must be ${kind} greater than or equal to ${min}.`
        : `${variableOf(name)} must be ${kind} from ${min} to ${max}.`,
    );
  }
  return value;
}

function effortSetting(env: Environment): Effort | undefined {
  const text = readVariable(env, "EFFORT")?.toLowerCase();
  const effort = EFFORTS.find((each) => each === text);
  if (text && !effort)
    throw new Error(`EFFORT must be one of: ${EFFORTS.join(", ")}.`);
  return effort;
}

export function toolCallsSetting(env: Environment): ToolCallStyle | undefined {
  const text = readVariable(env, "TOOL_CALLS")?.toLowerCase();
  const style = TOOL_CALL_STYLES.find((each) => each === text);
  if (text && !style)
    throw new Error(
      `TOOL_CALLS must be one of: ${TOOL_CALL_STYLES.join(", ")}.`,
    );
  return style;
}

export function loadModelSettings(env: Environment): ModelSettings {
  const stops = readVariable(env, "STOP_SEQUENCES")
    ?.split(",")
    .map((text) => text.trim())
    .filter(Boolean);
  return {
    reasoning: effortSetting(env),
    temperature: numberSetting(env, "temperature"),
    topP: numberSetting(env, "top_p"),
    topK: numberSetting(env, "top_k"),
    presencePenalty: numberSetting(env, "presence_penalty"),
    frequencyPenalty: numberSetting(env, "frequency_penalty"),
    seed: numberSetting(env, "seed"),
    stopSequences: stops?.length ? stops : undefined,
  };
}

/** Settings by the names that they have in the environment. */
export const asVariables = (
  settings: Partial<Record<SettingName, string>>,
): Environment =>
  Object.fromEntries(
    Object.entries(settings).map(([name, value]) => [
      name.toUpperCase(),
      value,
    ]),
  );

/** Throws if one of the settings cannot be used. */
export function checkSettings(env: Environment): void {
  loadModelSettings(env);
  toolCallsSetting(env);
  for (const name of SETTING_NAMES)
    if (settingInfo(name).range) numberSetting(env, name);
}

/** What providers call the settings when they say that one has no effect. */
const SDK_NAMES: Record<string, SettingName> = {
  reasoning: "effort",
  reasoningEffort: "effort",
  temperature: "temperature",
  topP: "top_p",
  topK: "top_k",
  maxOutputTokens: "max_tokens",
  presencePenalty: "presence_penalty",
  frequencyPenalty: "frequency_penalty",
  seed: "seed",
  stopSequences: "stop_sequences",
};
export const settingFor = (sdkName: string): SettingName | undefined =>
  Object.hasOwn(SDK_NAMES, sdkName) ? SDK_NAMES[sdkName] : undefined;
