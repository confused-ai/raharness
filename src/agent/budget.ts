import type { ModelError } from "../model/errors";
import { learnLimit, modelKey, profileOf } from "../model/profile";
import type { ToolDefinition } from "../tools/tool";
import type { HarnessConfig } from "../types";
import type { Usage } from "../usage";

/** How much of the conversation a request may contain. */
export type HistoryLimits = Pick<
  HarnessConfig,
  "maxHistoryChars" | "maxHistoryMessages"
>;

/** Token counts are estimates, and providers add text of their own. */
const SAFE_SHARE = 0.8;
/** Below this nothing useful can be done; the provider may still accept it. */
const MIN_HISTORY_CHARS = 2_000;

const USUAL_CHARS_PER_TOKEN = 4;
const MIN_CHARS_PER_TOKEN = 1.5;
/** Every change moves what is cleared, and with that costs the cache. */
const CHARS_PER_TOKEN_STEP = 0.25;
/** Short requests say little: what the provider adds is a large part of them. */
const MIN_MEASURED_SHARE = 1 / 4;

/** What the next request may have of a size that was refused. */
const AFTER_OVERFLOW = 0.7;
const MIN_SHARE = 0.05;

type Learned = {
  charsPerToken: number;
  /** How much of the window can be used, if it is smaller than it should be. */
  share: number;
};

const learned = new Map<string, Learned>();

function learnedAbout(config: HarnessConfig): Learned {
  const key = modelKey(config);
  let entry = learned.get(key);
  if (!entry) {
    entry = { charsPerToken: USUAL_CHARS_PER_TOKEN, share: 1 };
    learned.set(key, entry);
  }
  return entry;
}

const definitionSizes = new WeakMap<ToolDefinition[], number>();

/** What every request has besides the conversation. */
export function promptChars(
  system: string,
  definitions: ToolDefinition[],
): number {
  let size = definitionSizes.get(definitions);
  if (size === undefined) {
    size = JSON.stringify(definitions).length;
    definitionSizes.set(definitions, size);
  }
  return system.length + size;
}

/** The characters that fit the window next to a full reply. */
function roomInWindow(config: HarnessConfig): number {
  const { contextTokens, maxOutputTokens } = profileOf(config);
  return (contextTokens - maxOutputTokens) * learnedAbout(config).charsPerToken;
}

/** The user's limits, or less if the model has no room for that much. */
export function historyLimits(
  config: HarnessConfig,
  otherChars: number,
): HistoryLimits {
  const fits =
    roomInWindow(config) * learnedAbout(config).share * SAFE_SHARE - otherChars;
  return {
    maxHistoryChars: Math.min(
      config.maxHistoryChars,
      Math.max(MIN_HISTORY_CHARS, Math.floor(fits)),
    ),
    maxHistoryMessages: config.maxHistoryMessages,
  };
}

/** Compares a request with what the provider counted. Only ever gets stricter. */
export function learnTokenSize(
  config: HarnessConfig,
  sentChars: number,
  { inputTokens, cacheReadTokens, cacheWriteTokens }: Usage,
): void {
  const tokens = inputTokens + cacheReadTokens + cacheWriteTokens;
  if (tokens < profileOf(config).contextTokens * MIN_MEASURED_SHARE) return;
  const entry = learnedAbout(config);
  const measured =
    Math.floor(sentChars / tokens / CHARS_PER_TOKEN_STEP) *
    CHARS_PER_TOKEN_STEP;
  entry.charsPerToken = Math.max(
    MIN_CHARS_PER_TOKEN,
    Math.min(entry.charsPerToken, measured),
  );
}

/** Makes room after the provider refused a request as too long. */
export function learnOverflow(
  config: HarnessConfig,
  sentChars: number,
  { contextTokens }: ModelError,
): void {
  const believed = profileOf(config).contextTokens;
  if (contextTokens && contextTokens < believed * SAFE_SHARE) {
    learnLimit(config, contextTokens);
    return;
  }
  const entry = learnedAbout(config);
  const used = Math.min(entry.share, sentChars / roomInWindow(config));
  entry.share = Math.max(MIN_SHARE, used * AFTER_OVERFLOW);
}
