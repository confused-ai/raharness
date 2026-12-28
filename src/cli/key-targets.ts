import {
  isProviderName,
  PROVIDER_NAMES,
  providerInfo,
  type ProviderName,
} from "../model/providers";
import type { Environment } from "../settings";
import { readVariable } from "../settings";

/** A setting besides the key, which says where or for whom requests are. */
export type Detail = {
  name: string;
  question: string;
  fallback?: string;
  optional?: boolean;
  isUrl?: boolean;
};

/** Where a key belongs: a provider, or the gateway at BASE_URL. */
export type Target = {
  id: ProviderName | "gateway" | "free" | "free-llm-router";
  label: string;
  keyName?: string;
  keyOptional: boolean;
  /** Where to get a key, or what to use in its place. */
  hint?: string;
  details: Detail[];
};

type Description = { label: string; hint?: string; details?: Detail[] };

const DESCRIPTIONS: Record<ProviderName, Description> = {
  anthropic: {
    label: "Anthropic (Claude)",
    hint: "https://platform.claude.com/settings/keys",
  },
  openai: { label: "OpenAI", hint: "https://platform.openai.com/api-keys" },
  azure: {
    label: "Azure OpenAI",
    details: [
      {
        name: "AZURE_RESOURCE_NAME",
        question: "Resource name (<name>.openai.azure.com)",
      },
    ],
  },
  google: {
    label: "Google Gemini",
    hint: "https://aistudio.google.com/apikey",
  },
  vertex: {
    label: "Google Vertex AI",
    hint: "leave the key empty to use Google's application default credentials",
    details: [
      {
        name: "GOOGLE_VERTEX_PROJECT",
        question: "Project (not needed with a key)",
        optional: true,
      },
      {
        name: "GOOGLE_VERTEX_LOCATION",
        question: "Location",
        fallback: "global",
      },
    ],
  },
  bedrock: {
    label: "Amazon Bedrock",
    hint: "leave the key empty to use AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY",
    details: [
      { name: "AWS_REGION", question: "Region", fallback: "us-east-1" },
    ],
  },
  mistral: { label: "Mistral", hint: "https://console.mistral.ai/api-keys" },
  xai: { label: "xAI (Grok)", hint: "https://console.x.ai" },
  groq: { label: "Groq", hint: "https://console.groq.com/keys" },
  deepseek: {
    label: "DeepSeek",
    hint: "https://platform.deepseek.com/api_keys",
  },
  vercel: { label: "Vercel AI Gateway", hint: "https://vercel.com/ai-gateway" },
  opencode: {
    label: "OpenCode Zen (paid models)",
    hint: "https://opencode.ai/auth",
  },
  "opencode-go": {
    label: "OpenCode Go (subscription)",
    hint: "https://opencode.ai/auth",
  },
  openrouter: { label: "OpenRouter", hint: "https://openrouter.ai/keys" },
  together: {
    label: "Together AI",
    hint: "https://api.together.ai/settings/api-keys",
  },
  fireworks: { label: "Fireworks AI", hint: "https://app.fireworks.ai" },
  cerebras: { label: "Cerebras", hint: "https://cloud.cerebras.ai" },
  ollama: { label: "Ollama, on this computer (no key)" },
  lmstudio: { label: "LM Studio, on this computer (no key)" },
  "openai-compatible": {
    label: "Another service with OpenAI's protocol",
    hint: "leave the key empty if the service needs none",
    details: [
      {
        name: "OPENAI_COMPATIBLE_BASE_URL",
        question: "Address (usually ends with /v1)",
        isUrl: true,
      },
    ],
  },
};

const GATEWAY: Target = {
  id: "gateway",
  label: "Your own gateway with Anthropic's protocol",
  keyName: "AUTH_TOKEN",
  keyOptional: false,
  details: [{ name: "BASE_URL", question: "Address", isUrl: true }],
};

const targetOf = (id: ProviderName): Target => {
  const { keyName, keyOptional = false } = providerInfo(id);
  return { id, keyName, keyOptional, details: [], ...DESCRIPTIONS[id] };
};

/** Models of OpenRouter, with its key. First, for those who only want to try it. */
const FREE: Target = {
  ...targetOf("openrouter"),
  id: "free",
  label: "Free models, through OpenRouter",
};

/** Has no models itself, but knows which free ones of OpenRouter work. */
export const FREE_RANKING: Target = {
  id: "free-llm-router",
  label: "Free LLM Router",
  keyName: "FREE_LLM_ROUTER_API_KEY",
  keyOptional: true,
  hint: "\nOptional: https://freellmrouter.com knows which free models had the fewest problems lately.\nIts key is free too, with a GitHub account. Or press Enter to go on without it.",
  details: [],
};

const OWN_KEYS = [...PROVIDER_NAMES.map(targetOf), GATEWAY];

/** What can be set up. */
export const TARGETS: Target[] = [FREE, ...OWN_KEYS];

/** Every key once. */
export const KEY_OWNERS: Target[] = [...OWN_KEYS, FREE_RANKING];

export function findTarget(id: string, among = TARGETS): Target {
  const target = among.find((candidate) => candidate.id === id);
  if (!target)
    throw new Error(
      `Unknown provider '${id}'. Use one of: ${among.map((known) => known.id).join(", ")}.`,
    );
  return target;
}

/** Whether the model in AI_MODEL, or the default one, is reached with this key. */
export function isInUse({ id }: Target, env: Environment): boolean {
  const prefix = /^([a-z-]+):/.exec(readVariable(env, "AI_MODEL") ?? "")?.[1];
  const usesGateway =
    prefix === undefined ||
    !isProviderName(prefix) ||
    (prefix === "anthropic" && readVariable(env, "BASE_URL") !== undefined);
  return usesGateway ? id === "gateway" : prefix === id;
}

/** Enough to tell keys apart, but not to use one. */
export const masked = (key: string): string =>
  key.length < 16 ? "••••" : `••••${key.slice(-4)}`;
