import type { HarnessConfig } from "../types";
import { providerInfo, type ProviderName } from "./providers";

const LOOKUP_TIMEOUT_MS = 5_000;

/** What a server says about a model. What it leaves out is not set. */
export type ModelInfo = {
  contextTokens?: number;
  /** The longest reply. */
  outputTokens?: number;
};

type Lookup = {
  config: HarnessConfig;
  /** The provider's address, without a slash at the end. */
  baseUrl: string;
  /** Asks the server. Returns undefined if it has no such page. */
  ask: (url: string, init?: RequestInit) => Promise<unknown>;
};

/** Follows keys into JSON of an unknown shape. */
const at = (value: unknown, ...keys: string[]): unknown =>
  keys.reduce<unknown>(
    (inner, key) =>
      typeof inner === "object" && inner !== null && Object.hasOwn(inner, key)
        ? (inner as Record<string, unknown>)[key]
        : undefined,
    value,
  );

const listAt = (value: unknown, ...keys: string[]): unknown[] => {
  const list = at(value, ...keys);
  return Array.isArray(list) ? list : [];
};

/** The smallest of the numbers that can be a number of tokens. */
function tokens(...values: unknown[]): number | undefined {
  const valid = values.filter(
    (value): value is number =>
      Number.isSafeInteger(value) && Number(value) > 0,
  );
  return valid.length > 0 ? Math.min(...valid) : undefined;
}

/** The part of an address that a server's own API starts with. */
const serverOf = (baseUrl: string): string => baseUrl.replace(/\/v1$/, "");

/**
 * Ollama gives a model a window that depends on the computer and its settings,
 * often a small one, and cuts longer prompts without an error. The window is
 * only known once the model is loaded, so an empty prompt loads it first.
 */
async function askOllama({ config, baseUrl, ask }: Lookup): Promise<ModelInfo> {
  const server = serverOf(baseUrl);
  const names = [config.model, `${config.model}:latest`];
  const loaded = async (): Promise<ModelInfo> => {
    const running = listAt(await ask(`${server}/api/ps`), "models").find(
      (each) =>
        names.includes(String(at(each, "model"))) ||
        names.includes(String(at(each, "name"))),
    );
    return { contextTokens: tokens(at(running, "context_length")) };
  };
  const info = await loaded();
  if (info.contextTokens) return info;
  await ask(`${server}/api/generate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: config.model, stream: false }),
    // Reading a large model from the disk takes long. The first request would
    // have to wait for it as well.
    signal: AbortSignal.timeout(config.requestTimeoutMs),
  });
  return loaded();
}

/** Known only when the model is loaded, which its first request does. */
async function askLmStudio({
  config,
  baseUrl,
  ask,
}: Lookup): Promise<ModelInfo> {
  const models = listAt(
    await ask(`${serverOf(baseUrl)}/api/v1/models`),
    "models",
  );
  const loaded = models.flatMap((model) =>
    listAt(model, "loaded_instances").filter(
      (instance) =>
        at(instance, "id") === config.model ||
        at(model, "key") === config.model,
    ),
  );
  return {
    contextTokens: tokens(
      ...loaded.map((instance) => at(instance, "config", "context_length")),
    ),
  };
}

/**
 * Many services add the window to OpenAI's list of models, each under another
 * name. OpenRouter also says what the provider that it prefers can do.
 */
async function askModelList({
  config,
  baseUrl,
  ask,
}: Lookup): Promise<ModelInfo> {
  const list = await ask(`${baseUrl}/models`);
  const model = (Array.isArray(list) ? list : listAt(list, "data")).find(
    (each) => at(each, "id") === config.model,
  );
  return {
    contextTokens: tokens(
      at(model, "context_length"),
      at(model, "context_window"),
      at(model, "max_model_len"),
      at(model, "top_provider", "context_length"),
      at(model, "limit", "context"),
    ),
    outputTokens: tokens(
      at(model, "top_provider", "max_completion_tokens"),
      at(model, "limit", "output"),
    ),
  };
}

const askOpenCode = (lookup: Lookup): Promise<ModelInfo> =>
  askModelList({ ...lookup, baseUrl: `${lookup.baseUrl}/v1` });

/** Any server, which may be llama.cpp: its list of models leaves the window out. */
async function askUnknownServer(lookup: Lookup): Promise<ModelInfo> {
  const info = await askModelList(lookup);
  if (info.contextTokens) return info;
  const props = await lookup.ask(`${serverOf(lookup.baseUrl)}/props`);
  return {
    contextTokens: tokens(at(props, "default_generation_settings", "n_ctx")),
  };
}

const LOOKUPS: Partial<
  Record<ProviderName, (lookup: Lookup) => Promise<ModelInfo>>
> = {
  ollama: askOllama,
  lmstudio: askLmStudio,
  opencode: askOpenCode,
  "opencode-go": askOpenCode,
  openrouter: askModelList,
  together: askModelList,
  fireworks: askModelList,
  cerebras: askModelList,
  "openai-compatible": askUnknownServer,
};

/** Whether the provider can be asked at all. */
export const canLookUp = (provider: ProviderName): boolean =>
  LOOKUPS[provider] !== undefined;

/** Asks the provider about the model. Finds nothing if it does not answer. */
export async function lookUpModel(
  config: HarnessConfig,
  signal?: AbortSignal,
): Promise<ModelInfo> {
  const { provider, apiKey, headers } = config;
  const baseUrl = config.baseUrl ?? providerInfo(provider).defaultUrl;
  const lookUp = LOOKUPS[provider];
  if (!lookUp || !baseUrl) return {};
  const ask: Lookup["ask"] = async (url, init = {}) => {
    const limits = [
      init.signal ?? AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      signal,
    ].filter((each) => each != null);
    const response = await fetch(url, {
      ...init,
      headers: {
        ...headers,
        ...(apiKey && { authorization: `Bearer ${apiKey}` }),
        ...Object.fromEntries(new Headers(init.headers)),
      },
      signal: AbortSignal.any(limits),
    });
    return response.ok ? response.json() : undefined;
  };
  try {
    return await lookUp({ config, baseUrl, ask });
  } catch {
    return {};
  }
}
