import { loadModelChecks, type ModelCheck } from "../storage/model-checks";
import type { HarnessConfig } from "../types";
import { canLookUp, lookUpModel, type ModelInfo } from "./model-info";
import type { ProviderName } from "./providers";

/** `text`: also looks for calls that the model wrote into its reply. */
export const TOOL_CALL_STYLES = ["native", "text"] as const;
export type ToolCallStyle = (typeof TOOL_CALL_STYLES)[number];

/** What a model can do. Nothing else in the harness looks at model names. */
export type ModelProfile = {
  /** What a request and its reply may have together. */
  contextTokens: number;
  /** `default`: nobody knows, so this is a careful guess. */
  source: "setting" | "provider" | "check" | "table" | "default";
  maxOutputTokens: number;
  toolCalls: ToolCallStyle;
  /** The longest result of one tool call. */
  toolOutputChars: number;
};

const DEFAULT_WINDOW = 32_000;
/** Below this, a task with tools hardly fits. */
const SMALL_WINDOW = 16_000;
/** Replies may not take more of a small window than this. */
const OUTPUT_SHARE = 1 / 4;

const MAX_TOOL_OUTPUT_CHARS = 12_000;
const MIN_TOOL_OUTPUT_CHARS = 2_000;
/** A tenth of the window, at about four characters per token. */
const TOOL_OUTPUT_CHARS_PER_TOKEN = 0.4;

const DEFAULT_OUTPUT = 16_000;
/** Thinking is part of a reply, and can take more than the default alone. */
const THINKING_OUTPUT = 32_000;

/** Claude 5 and later: these think unless they are told not to, and hide it. */
const THINKS_BY_DEFAULT =
  /claude-(opus|sonnet|haiku|fable|mythos)-([5-9]|\d\d)(?!\d)/;

export const thinksByDefault = (model: string): boolean =>
  THINKS_BY_DEFAULT.test(model.toLowerCase());

/** Models that only their makers and large clouds offer. */
const HOSTED_ONLY = /claude|gemini|grok|gpt-(?!oss)|(^|\/)o[134]\b/;

/** What a model has everywhere. Hosts often offer less than the maker says. */
const WINDOWS: [RegExp, number][] = [
  [/claude/, 200_000],
  [/gemini|gpt-4\.1/, 1_000_000],
  [/gpt-5|(^|\/)o[134]\b/, 200_000],
  [/gpt-4o|gpt-4-turbo|gpt-oss|grok/, 128_000],
  [/gpt-4/, 8_000],
  [/gpt-3\.5/, 16_000],
  [/deepseek|kimi|glm-[4-9]/, 128_000],
  [/llama-?(3\.[1-9]|[4-9])/, 128_000],
  [/(mistral|magistral)-(large|medium|small)|codestral|devstral/, 128_000],
];

/** These run what the user gave them, with a window that the user chose. */
const LOCAL: readonly ProviderName[] = [
  "ollama",
  "lmstudio",
  "openai-compatible",
];

/** Such a model can be of any size, and its name says little. */
export const runsWhereTheUserSays = ({ provider }: HarnessConfig): boolean =>
  LOCAL.includes(provider);

type Known = {
  info: ModelInfo;
  check?: ModelCheck;
  /** The most that the model took, from an error that said so. */
  limit?: number;
  lookups: number;
};

/** A server that is still starting gets another chance, but not forever. */
const MAX_LOOKUPS = 3;

const known = new Map<string, Known>();

/** The same model can behave differently on another server. */
export function modelKey({ provider, model, baseUrl }: HarnessConfig): string {
  const { host = "", pathname = "" } = baseUrl ? new URL(baseUrl) : {};
  return `${provider}:${model}${host && `@${host}${pathname}`}`;
}

function knownAbout(config: HarnessConfig): Known {
  const key = modelKey(config);
  let entry = known.get(key);
  if (!entry) {
    entry = { info: {}, check: loadModelChecks()[key], lookups: 0 };
    known.set(key, entry);
  }
  return entry;
}

function windowOf(
  config: HarnessConfig,
): Pick<ModelProfile, "contextTokens" | "source"> {
  const { info, check } = knownAbout(config);
  if (config.contextTokens)
    return { contextTokens: config.contextTokens, source: "setting" };
  if (info.contextTokens)
    return { contextTokens: info.contextTokens, source: "provider" };
  if (check?.contextTokens)
    return { contextTokens: check.contextTokens, source: "check" };
  const name = config.model.toLowerCase();
  const [, usual] = WINDOWS.find(([pattern]) => pattern.test(name)) ?? [];
  return usual && !LOCAL.includes(config.provider)
    ? { contextTokens: usual, source: "table" }
    : { contextTokens: DEFAULT_WINDOW, source: "default" };
}

function toolCallsOf(config: HarnessConfig): ToolCallStyle {
  return (
    config.toolCalls ??
    knownAbout(config).check?.toolCalls ??
    (HOSTED_ONLY.test(config.model.toLowerCase()) ? "native" : "text")
  );
}

/** What is known about the model by now. */
export function profileOf(config: HarnessConfig): ModelProfile {
  const { info, limit = Infinity } = knownAbout(config);
  const { contextTokens: window, source } = windowOf(config);
  const contextTokens = Math.min(window, limit);
  return {
    contextTokens,
    source: contextTokens < window ? "provider" : source,
    maxOutputTokens: Math.min(
      config.maxTokens ??
        (thinksByDefault(config.model) ? THINKING_OUTPUT : DEFAULT_OUTPUT),
      info.outputTokens ?? Infinity,
      Math.floor(contextTokens * OUTPUT_SHARE),
    ),
    toolCalls: toolCallsOf(config),
    toolOutputChars: Math.min(
      MAX_TOOL_OUTPUT_CHARS,
      Math.max(
        MIN_TOOL_OUTPUT_CHARS,
        Math.floor(contextTokens * TOOL_OUTPUT_CHARS_PER_TOKEN),
      ),
    ),
  };
}

/**
 * Asks the provider for what is not known yet. Does nothing after that, so it
 * can be called before every request.
 */
export async function learnProfile(
  config: HarnessConfig,
  signal?: AbortSignal,
): Promise<void> {
  const entry = knownAbout(config);
  if (
    config.contextTokens ||
    entry.info.contextTokens ||
    entry.lookups >= MAX_LOOKUPS ||
    !canLookUp(config.provider)
  )
    return;
  entry.lookups++;
  entry.info = await lookUpModel(config, signal);
}

/** Remembers the window that a provider named when it refused a request. */
export function learnLimit(config: HarnessConfig, contextTokens: number): void {
  const entry = knownAbout(config);
  entry.limit = Math.min(entry.limit ?? Infinity, contextTokens);
}

/** Uses the result of a check from now on. */
export function useCheck(config: HarnessConfig, check: ModelCheck): void {
  knownAbout(config).check = check;
}

const HOW_TO_RAISE: Partial<Record<ProviderName, string>> = {
  ollama:
    "Start Ollama with OLLAMA_CONTEXT_LENGTH=32000, if the computer has enough memory.",
  lmstudio: "Load the model with a longer context in LM Studio.",
};

const warned = new Set<string>();

/** What the user should know about the window. Says it once for each model. */
export function windowNotice(config: HarnessConfig): string | undefined {
  const { contextTokens, source } = profileOf(config);
  const isGuess = source === "default";
  const isSmall = contextTokens < SMALL_WINDOW && source !== "setting";
  const key = `${modelKey(config)} ${contextTokens}`;
  if ((!isGuess && !isSmall) || warned.has(key)) return undefined;
  warned.add(key);
  const size = contextTokens.toLocaleString("en");
  return isGuess
    ? `The context window of ${config.model} is not known, so ${size} tokens are assumed. Set CONTEXT_TOKENS, or measure it with /model check.`
    : `${config.model} has a context window of only ${size} tokens, which is little for work with tools. ${HOW_TO_RAISE[config.provider] ?? ""}`.trim();
}
