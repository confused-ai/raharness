import type { LanguageModel, streamText } from "ai";
import type { HarnessConfig } from "../types";
import { conversationId } from "./conversation";
import { withInferenceProfiles } from "./inference-profile";
import { monitoredFetch } from "./monitored-fetch";

type ProviderOptions = NonNullable<
  Parameters<typeof streamText>[0]["providerOptions"]
>;

export type ConnectedModel = {
  model: LanguageModel;
  /** Options for every request. */
  options?: ProviderOptions;
  /** Marks a message as the end of a part to cache. Not set if caching is automatic. */
  cacheMark?: ProviderOptions;
  /**
   * Has a model that hides its thoughts send a summary of them. They cost the
   * same, but something arrives meanwhile, so that it does not look stuck.
   */
  visibleThinking?: ProviderOptions;
  /** The tool call ids that the provider accepts, if it is stricter than most. */
  toolCallId?: RegExp;
};

type Settings = {
  apiKey?: string;
  baseURL?: string;
  fetch: typeof fetch;
};

type Provider = {
  /** The environment variable with the API key. */
  keyName?: string;
  /** The key may be left out: it is not needed, or there are other credentials. */
  keyOptional?: boolean;
  defaultUrl?: string;
  /** There is no default address, so the user has to give one. */
  urlRequired?: boolean;
  /** Loads the provider's package only when it is used. */
  connect: (model: string, settings: Settings) => Promise<ConnectedModel>;
};

const ANTHROPIC_CACHE_MARK = {
  anthropic: { cacheControl: { type: "ephemeral" } },
} satisfies ProviderOptions;

const ANTHROPIC_VISIBLE_THINKING = {
  anthropic: { thinking: { type: "adaptive", display: "summarized" } },
} satisfies ProviderOptions;

/** Any service that speaks OpenAI's chat completions protocol. */
function openAICompatible(
  name: string,
  settings: Omit<Provider, "connect">,
): Provider {
  return {
    ...settings,
    connect: async (model, { baseURL = settings.defaultUrl, ...rest }) => {
      const { createOpenAICompatible } =
        await import("@ai-sdk/openai-compatible");
      const provider = createOpenAICompatible({
        ...rest,
        name,
        baseURL: baseURL!,
        includeUsage: true,
      });
      return { model: provider(model) };
    },
  };
}

/** OpenCode Go asks each app to give its own name, not only its library's. */
const APP_AGENT = "raharness/1.0";

/** Tells OpenCode which requests belong together, for its caches. */
const withSession = (send: typeof fetch): typeof fetch =>
  Object.assign(
    (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      headers.set("x-opencode-session", conversationId());
      return send(input, { ...init, headers });
    },
    { preconnect: send.preconnect },
  );

/**
 * OpenCode's Zen and Go. It can translate between protocols, but a model's own
 * one keeps its caching and thinking.
 */
function openCode(name: string, defaultUrl: string): Provider {
  return {
    keyName: "OPENCODE_API_KEY",
    defaultUrl,
    connect: async (model, { baseURL = defaultUrl, apiKey, fetch }) => {
      const at = (path: string) => ({
        apiKey,
        baseURL: `${baseURL}/${path}`,
        fetch: withSession(fetch),
        headers: { "user-agent": APP_AGENT },
      });
      if (/^(claude|qwen)/.test(model)) {
        const { createAnthropic } = await import("@ai-sdk/anthropic");
        return {
          model: createAnthropic(at("anthropic/v1"))(model),
          cacheMark: ANTHROPIC_CACHE_MARK,
          visibleThinking: model.startsWith("claude")
            ? ANTHROPIC_VISIBLE_THINKING
            : undefined,
        };
      }
      if (model.startsWith("gemini-")) {
        const { createGoogle } = await import("@ai-sdk/google");
        return { model: createGoogle(at("google/v1beta"))(model) };
      }
      if (model.startsWith("gpt-")) {
        const { createOpenAI } = await import("@ai-sdk/openai");
        return {
          model: createOpenAI(at("openai/v1"))(model),
          options: { openai: { store: false } },
        };
      }
      const { createOpenAICompatible } =
        await import("@ai-sdk/openai-compatible");
      const provider = createOpenAICompatible({
        ...at("openai/v1"),
        name,
        includeUsage: true,
      });
      return { model: provider(model) };
    },
  };
}

// OpenAI, Azure and xAI keep conversations on their servers unless told not to.
const PROVIDERS = {
  anthropic: {
    keyName: "ANTHROPIC_API_KEY",
    connect: async (model, { baseURL, ...settings }) => {
      const { createAnthropic } = await import("@ai-sdk/anthropic");
      const provider = createAnthropic({
        ...settings,
        // Another address can be a gateway to Amazon Bedrock.
        fetch: baseURL ? withInferenceProfiles(settings.fetch) : settings.fetch,
        baseURL: baseURL?.replace(/(\/v1)?$/, "/v1"),
      });
      return {
        model: provider(model),
        cacheMark: ANTHROPIC_CACHE_MARK,
        visibleThinking: ANTHROPIC_VISIBLE_THINKING,
      };
    },
  },
  openai: {
    keyName: "OPENAI_API_KEY",
    connect: async (model, settings) => {
      const { createOpenAI } = await import("@ai-sdk/openai");
      return {
        model: createOpenAI(settings)(model),
        options: { openai: { store: false } },
      };
    },
  },
  azure: {
    keyName: "AZURE_API_KEY",
    connect: async (model, settings) => {
      const { createAzure } = await import("@ai-sdk/azure");
      return {
        model: createAzure(settings)(model),
        options: { azure: { store: false } },
      };
    },
  },
  google: {
    keyName: "GOOGLE_GENERATIVE_AI_API_KEY",
    connect: async (model, settings) => {
      const { createGoogle } = await import("@ai-sdk/google");
      return { model: createGoogle(settings)(model) };
    },
  },
  vertex: {
    keyName: "GOOGLE_VERTEX_API_KEY",
    keyOptional: true,
    connect: async (model, { apiKey, ...settings }) => {
      if (model.startsWith("claude-")) {
        const { createGoogleVertexAnthropic } =
          await import("@ai-sdk/google-vertex/anthropic");
        return {
          model: createGoogleVertexAnthropic(settings)(model),
          cacheMark: ANTHROPIC_CACHE_MARK,
          visibleThinking: ANTHROPIC_VISIBLE_THINKING,
        };
      }
      const { createGoogleVertex } = await import("@ai-sdk/google-vertex");
      return { model: createGoogleVertex({ ...settings, apiKey })(model) };
    },
  },
  bedrock: {
    keyName: "AWS_BEARER_TOKEN_BEDROCK",
    keyOptional: true,
    connect: async (model, settings) => {
      const { createAmazonBedrock } = await import("@ai-sdk/amazon-bedrock");
      return {
        model: createAmazonBedrock(settings)(model),
        // Many other models on Bedrock reject requests with cache marks.
        cacheMark: model.includes("claude")
          ? { bedrock: { cachePoint: { type: "default" } } }
          : undefined,
        visibleThinking: {
          bedrock: {
            reasoningConfig: { type: "adaptive", display: "summarized" },
          },
        },
      };
    },
  },
  mistral: {
    keyName: "MISTRAL_API_KEY",
    connect: async (model, settings) => {
      const { createMistral } = await import("@ai-sdk/mistral");
      return {
        model: createMistral(settings)(model),
        toolCallId: /^[a-zA-Z0-9]{9}$/,
      };
    },
  },
  xai: {
    keyName: "XAI_API_KEY",
    connect: async (model, settings) => {
      const { createXai } = await import("@ai-sdk/xai");
      return {
        model: createXai(settings)(model),
        options: { xai: { store: false } },
      };
    },
  },
  groq: {
    keyName: "GROQ_API_KEY",
    connect: async (model, settings) => {
      const { createGroq } = await import("@ai-sdk/groq");
      return { model: createGroq(settings)(model) };
    },
  },
  deepseek: {
    keyName: "DEEPSEEK_API_KEY",
    connect: async (model, settings) => {
      const { createDeepSeek } = await import("@ai-sdk/deepseek");
      return { model: createDeepSeek(settings)(model) };
    },
  },
  /** Vercel's AI Gateway: one key for the models of many providers. */
  vercel: {
    keyName: "AI_GATEWAY_API_KEY",
    connect: async (model, settings) => {
      const { createGateway } = await import("ai");
      return {
        model: createGateway(settings)(model),
        cacheMark: model.startsWith("anthropic/")
          ? ANTHROPIC_CACHE_MARK
          : undefined,
        visibleThinking: ANTHROPIC_VISIBLE_THINKING,
      };
    },
  },
  opencode: openCode("opencode", "https://opencode.ai/inference"),
  "opencode-go": openCode("opencode-go", "https://opencode.ai/inference/go"),
  openrouter: openAICompatible("openrouter", {
    keyName: "OPENROUTER_API_KEY",
    defaultUrl: "https://openrouter.ai/api/v1",
  }),
  together: openAICompatible("together", {
    keyName: "TOGETHER_API_KEY",
    defaultUrl: "https://api.together.xyz/v1",
  }),
  fireworks: openAICompatible("fireworks", {
    keyName: "FIREWORKS_API_KEY",
    defaultUrl: "https://api.fireworks.ai/inference/v1",
  }),
  cerebras: openAICompatible("cerebras", {
    keyName: "CEREBRAS_API_KEY",
    defaultUrl: "https://api.cerebras.ai/v1",
  }),
  ollama: openAICompatible("ollama", {
    keyOptional: true,
    defaultUrl: "http://localhost:11434/v1",
  }),
  lmstudio: openAICompatible("lmstudio", {
    keyOptional: true,
    defaultUrl: "http://localhost:1234/v1",
  }),
  "openai-compatible": openAICompatible("openai-compatible", {
    keyName: "OPENAI_COMPATIBLE_API_KEY",
    keyOptional: true,
    urlRequired: true,
  }),
} satisfies Record<string, Provider>;

export type ProviderName = keyof typeof PROVIDERS;

export const PROVIDER_NAMES = Object.keys(PROVIDERS) as ProviderName[];

export const isProviderName = (name: string): name is ProviderName =>
  Object.hasOwn(PROVIDERS, name);

export const providerInfo = (name: ProviderName): Omit<Provider, "connect"> =>
  PROVIDERS[name];

const connections = new WeakMap<HarnessConfig, Promise<ConnectedModel>>();

/** Keeps the connection, because some providers log in once and reuse that. */
export function connectModel(config: HarnessConfig): Promise<ConnectedModel> {
  let connection = connections.get(config);
  if (!connection) {
    const provider: Provider = PROVIDERS[config.provider];
    connection = provider.connect(config.model, {
      apiKey: config.apiKey,
      baseURL: config.baseUrl,
      fetch: monitoredFetch,
    });
    connections.set(config, connection);
  }
  return connection;
}
