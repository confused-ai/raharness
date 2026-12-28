import { errorMessage } from "./errors";
import { COMMAND, environmentFile } from "./installed";
import { parsePrices } from "./model/prices";
import {
  PROVIDER_NAMES,
  isProviderName,
  providerInfo,
  type ProviderName,
} from "./model/providers";
import {
  loadModelSettings,
  numberSetting,
  readVariable as read,
  toolCallsSetting,
  type Environment,
  type SettingName,
} from "./settings";
import type { HarnessConfig } from "./types";

export const DEFAULT_MODEL = "global.anthropic.claude-haiku-5-5";

type Connection = Pick<
  HarnessConfig,
  "provider" | "model" | "apiKey" | "baseUrl" | "headers"
>;

/** What the user can add by running the setup. */
export class MissingSetting extends Error {
  constructor(readonly variable: string) {
    super(
      `${variable} is required. Run \`${COMMAND} setup\`, or set it in ${environmentFile()} or the environment.`,
    );
  }
}

function required(env: Environment, name: string): string {
  const value = read(env, name);
  if (!value) throw new MissingSetting(name);
  return value;
}

function isLocalHost(hostname: string): boolean {
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

/** Checks an address that will receive the API key and the conversation. */
export function checkedUrl(name: string, value: string): string {
  if (!URL.canParse(value))
    throw new Error(`${name} must be a valid absolute URL.`);
  const url = new URL(value);
  if (url.protocol !== "https:" && !isLocalHost(url.hostname))
    throw new Error(`${name} must use HTTPS outside localhost.`);
  return url.toString().replace(/\/+$/, "");
}

/** Splits `provider:model`. Model names can contain colons themselves. */
function parseModel(value: string): { provider?: ProviderName; model: string } {
  const [, prefix, model] = /^([a-z-]+):(.*)$/.exec(value) ?? [];
  if (prefix === undefined) return { model: value };
  if (!isProviderName(prefix))
    throw new Error(
      `Unknown provider '${prefix}' in the model '${value}'. Use one of: ${PROVIDER_NAMES.join(", ")}.`,
    );
  if (!model)
    throw new Error(`'${value}' must name a model after the provider.`);
  return { provider: prefix, model };
}

/**
 * Without a provider, the model is reached through the gateway at BASE_URL,
 * which speaks Anthropic's protocol. Other providers never use BASE_URL and
 * AUTH_TOKEN, so that no key or conversation is sent to the wrong service.
 */
export function loadConnection(env: Environment): Connection {
  const { provider, model } = parseModel(
    read(env, "AI_MODEL") ?? DEFAULT_MODEL,
  );
  if (!provider || (provider === "anthropic" && read(env, "BASE_URL")))
    return {
      provider: "anthropic",
      model,
      apiKey: required(env, "AUTH_TOKEN"),
      baseUrl: checkedUrl("BASE_URL", required(env, "BASE_URL")),
      headers: { "x-model-provider": "bedrock" },
    };

  const { keyName, keyOptional, urlRequired } = providerInfo(provider);
  const urlName = `${provider.toUpperCase().replaceAll("-", "_")}_BASE_URL`;
  const baseUrl = urlRequired ? required(env, urlName) : read(env, urlName);
  return {
    provider,
    model,
    apiKey:
      keyName && (keyOptional ? read(env, keyName) : required(env, keyName)),
    baseUrl: baseUrl && checkedUrl(urlName, baseUrl),
    headers: {},
  };
}

/** Why the model in AI_MODEL cannot be used, as far as the settings tell. */
export function connectionProblem(env: Environment): Error | undefined {
  try {
    loadConnection(env);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error : new Error(errorMessage(error));
  }
}

/** The same settings, but for another model. */
const loadOther = (env: Environment, model: string): HarnessConfig =>
  loadConfig({
    ...env,
    AI_MODEL: model,
    AI_FALLBACK_MODELS: undefined,
    JUDGE_MODEL: undefined,
    // These describe the model in AI_MODEL.
    CONTEXT_TOKENS: undefined,
    TOOL_CALLS: undefined,
  });

/** Checked at once, so that a mistake does not show only in an emergency. */
function loadFallbacks(
  env: Environment,
  { provider, model: name }: Connection,
): HarnessConfig[] {
  const models = read(env, "AI_FALLBACK_MODELS")?.split(",") ?? [];
  return models
    .map((model) => model.trim())
    .filter(Boolean)
    .map((model) => loadOther(env, model))
    .filter((other) => other.provider !== provider || other.model !== name);
}

function loadJudge(env: Environment): HarnessConfig | undefined {
  const model = read(env, "JUDGE_MODEL");
  try {
    return model ? loadOther(env, model) : undefined;
  } catch (error) {
    throw new Error(`JUDGE_MODEL cannot be used: ${errorMessage(error)}`);
  }
}

export function loadConfig(env: Environment = Bun.env): HarnessConfig {
  const limit = (name: SettingName): number => {
    const value = numberSetting(env, name);
    if (value === undefined) throw new Error(`${name} has no default.`);
    return value;
  };
  const connection = loadConnection(env);
  return {
    ...connection,
    fallbacks: loadFallbacks(env, connection),
    judge: loadJudge(env),
    modelSettings: loadModelSettings(env),
    requestTimeoutMs: limit("request_timeout_ms"),
    maxTokens: numberSetting(env, "max_tokens"),
    contextTokens: numberSetting(env, "context_tokens"),
    toolCalls: toolCallsSetting(env),
    maxRetries: limit("max_retries"),
    maxAgentSteps: limit("max_agent_steps"),
    maxTurnTokens: limit("max_turn_tokens"),
    maxTurnCost: numberSetting(env, "max_turn_cost"),
    maxDayCost: numberSetting(env, "max_day_cost"),
    prices: parsePrices(read(env, "MODEL_PRICES")),
    toolTimeoutMs: limit("tool_timeout_ms"),
    checkTimeoutMs: limit("check_timeout_ms"),
    maxToolConcurrency: limit("max_tool_concurrency"),
    maxToolCallsPerStep: limit("max_tool_calls_per_step"),
    reuseMinutes: limit("reuse_minutes"),
    maxHistoryChars: limit("max_history_chars"),
    maxHistoryMessages: limit("max_history_messages"),
    maxVisibleTools: limit("max_visible_tools"),
  };
}
