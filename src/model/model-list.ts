import { z } from "zod";
import { providerInfo, type ProviderName } from "./providers";

const TIMEOUT_MS = 15_000;

/** Where these list their models. The others have no list, or it is at `/models`. */
const ADDRESSES: Partial<Record<ProviderName, string>> = {
  anthropic: "https://api.anthropic.com/v1",
  openai: "https://api.openai.com/v1",
  google: "https://generativelanguage.googleapis.com/v1beta",
  mistral: "https://api.mistral.ai/v1",
  xai: "https://api.x.ai/v1",
  groq: "https://api.groq.com/openai/v1",
  deepseek: "https://api.deepseek.com",
};

/** Their models depend on the account, or their address is not for listing. */
const WITHOUT_LIST: ProviderName[] = ["azure", "vertex", "bedrock"];

/** The gateway answers without a key, but at another address than for requests. */
const VERCEL_LIST = "https://ai-gateway.vercel.sh/v1";

const NOT_FOR_CHAT =
  /embed|whisper|tts|transcribe|speech|dall-e|image|moderation|realtime|audio|rerank|sora|veo|imagen/i;

const modelSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  created: z.number().optional().catch(undefined),
  supportedGenerationMethods: z.array(z.string()).optional(),
  type: z.string().optional().catch(undefined),
  cost: z
    .object({ text: z.object({ input: z.object({ price: z.number() }) }) })
    .optional()
    .catch(undefined),
});
const listSchema = z.union([
  z.array(modelSchema),
  z.object({ data: z.array(modelSchema) }).transform(({ data }) => data),
  z.object({ models: z.array(modelSchema) }).transform(({ models }) => models),
]);

/** The provider does not accept the key. */
export class KeyRefused extends Error {}

const isOpenCode = (provider: ProviderName): boolean =>
  provider === "opencode" || provider === "opencode-go";

/**
 * OpenCode also lists models that are not for chat, and Zen free ones that only
 * OpenCode's own app may use.
 */
function servesUs(
  provider: ProviderName,
  { type, cost }: z.infer<typeof modelSchema>,
): boolean {
  if (!isOpenCode(provider)) return true;
  if (type && type !== "chat") return false;
  return provider !== "opencode" || cost?.text.input.price !== 0;
}

function listAddress(
  provider: ProviderName,
  baseUrl?: string,
): string | undefined {
  if (WITHOUT_LIST.includes(provider)) return undefined;
  // As in providers.ts, where the version may be left out for Anthropic.
  if (baseUrl && provider === "anthropic")
    return baseUrl.replace(/(\/v1)?$/, "/v1");
  if (isOpenCode(provider))
    return `${baseUrl ?? providerInfo(provider).defaultUrl}/v1`;
  if (baseUrl) return baseUrl;
  if (provider === "vercel") return VERCEL_LIST;
  return ADDRESSES[provider] ?? providerInfo(provider).defaultUrl;
}

function keyHeaders(
  provider: ProviderName,
  apiKey?: string,
): Record<string, string> {
  if (provider === "anthropic")
    return { "anthropic-version": "2023-06-01", "x-api-key": apiKey ?? "" };
  if (!apiKey) return {};
  return provider === "google"
    ? { "x-goog-api-key": apiKey }
    : { authorization: `Bearer ${apiKey}` };
}

/**
 * The models that can be used with this key, the newest first if that is known.
 * Undefined if the provider does not tell. Throws KeyRefused, or if it cannot be reached.
 */
export async function listModels(
  provider: ProviderName,
  connection: { apiKey?: string; baseUrl?: string; signal?: AbortSignal },
): Promise<string[] | undefined> {
  const { apiKey, baseUrl, signal } = connection;
  const address = listAddress(provider, baseUrl);
  if (!address) return undefined;
  const pageSize = { anthropic: "?limit=1000", google: "?pageSize=1000" };
  const query = provider in pageSize ? pageSize[provider as "google"] : "";
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const response = await fetch(`${address}/models${query}`, {
    headers: keyHeaders(provider, apiKey),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    // The key must not follow to another address.
    redirect: "error",
  });
  // Google and xAI answer a wrong key with 400.
  if (response.status === 401 || (response.status === 400 && apiKey))
    throw new KeyRefused("The provider does not accept this key.");
  if (!response.ok) return undefined;
  const list = listSchema.safeParse(await response.json().catch(() => null));
  if (!list.success) return undefined;
  const models = list.data
    .filter(
      ({ supportedGenerationMethods: methods }) =>
        !methods || methods.includes("generateContent"),
    )
    .filter((model) => servesUs(provider, model))
    .toSorted((a, b) => (b.created ?? 0) - (a.created ?? 0))
    .map(({ id, name }) => id ?? name?.replace(/^models\//, "") ?? "")
    .filter((model) => model && !NOT_FOR_CHAT.test(model));
  // A gateway can have the same model from two places.
  return [...new Set(models)];
}
