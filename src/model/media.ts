import {
  createGateway,
  experimental_generateVideo as generateVideo,
  generateImage,
  generateSpeech,
  type CallWarning,
  type ImageModel,
  type SpeechModel,
} from "ai";
import { checkedUrl } from "../config";
import { readVariable, type Environment } from "../settings";
import { makeGoogleVideo } from "./google-video";
import { monitoredFetch } from "./monitored-fetch";
import { providerInfo, type ProviderName } from "./providers";

export const MEDIA_KINDS = [
  "image",
  "speech",
  "music",
  "sound",
  "video",
] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

export const SHAPES = ["wide", "tall", "square"] as const;
export type Shape = (typeof SHAPES)[number];

const RATIOS = { wide: "16:9", tall: "9:16", square: "1:1" } as const;
/** OpenAI takes sizes instead. */
const SIZES = {
  wide: "1536x1024",
  tall: "1024x1536",
  square: "1024x1024",
} as const;

type VideoModel = Parameters<typeof generateVideo>[0]["model"];
export type Settings = {
  apiKey: string;
  baseURL?: string;
  fetch: typeof fetch;
};

type Service = {
  /** What the user calls it. */
  label: string;
  /** The model for each kind of media that it has. */
  models: Partial<Record<MediaKind, string>>;
  image?: (model: string, settings: Settings) => Promise<ImageModel>;
  speech?: (model: string, settings: Settings) => Promise<SpeechModel>;
  video?: (
    model: string,
    settings: Settings,
    request: MediaRequest,
    options: MakeOptions,
  ) => Promise<MadeMedia>;
};

/** For the services whose models for video the AI SDK knows. */
const videoWith =
  (
    modelOf: (model: string, settings: Settings) => Promise<VideoModel>,
  ): Service["video"] =>
  async (model, settings, request, { signal, timeoutMs, pollMs }) => {
    const { text, shape, seconds, from } = request;
    const { video, warnings } = await generateVideo({
      maxRetries: 0,
      abortSignal: signal,
      model: await modelOf(model, settings),
      prompt: from ? { text, image: from } : text,
      ...(shape && { aspectRatio: RATIOS[shape] }),
      ...(seconds && { duration: seconds }),
      poll: { intervalMs: pollMs, timeoutMs },
    });
    return { bytes: video.uint8Array, mediaType: video.mediaType, warnings };
  };

/** Providers that make media, in the order in which their keys are used. */
const SERVICES = {
  openai: {
    label: "OpenAI",
    // No model for speech: OpenAI ends all of them on 6 January 2027, without another
    // one that takes the same calls. SPEECH_MODEL can still name one.
    models: { image: "gpt-image-2.6-flare" },
    image: async (model, settings) =>
      (await import("@ai-sdk/openai")).createOpenAI(settings).image(model),
    speech: async (model, settings) =>
      (await import("@ai-sdk/openai")).createOpenAI(settings).speech(model),
  },
  google: {
    label: "Google",
    models: {
      image: "gemini-nano-banana-3",
      speech: "gemini-3.8-flash-tts",
      video: "gemini-omni-1.2-flash",
    },
    image: async (model, settings) =>
      (await import("@ai-sdk/google")).createGoogle(settings).image(model),
    speech: async (model, settings) =>
      (await import("@ai-sdk/google")).createGoogle(settings).speech(model),
    video: makeGoogleVideo,
  },
  xai: {
    label: "xAI",
    models: {
      image: "grok-imagine-image-2.0",
      video: "grok-imagine-video-1.5",
    },
    image: async (model, settings) =>
      (await import("@ai-sdk/xai")).createXai(settings).image(model),
    video: videoWith(async (model, settings) =>
      (await import("@ai-sdk/xai")).createXai(settings).video(model),
    ),
  },
  mistral: {
    label: "Mistral",
    models: { speech: "voxtral-mini-tts-latest" },
    speech: async (model, settings) =>
      (await import("@ai-sdk/mistral")).createMistral(settings).speech(model),
  },
  vercel: {
    label: "Vercel AI Gateway",
    models: {
      image: "openai/gpt-image-2.6-flare",
      speech: "google/gemini-3.8-flash-tts",
      music: "elevenlabs/music-v2.5",
      sound: "elevenlabs/sound-effects-v2",
      video: "google/veo-3.1-fast-generate-001",
    },
    image: async (model, settings) => createGateway(settings).image(model),
    speech: async (model, settings) => createGateway(settings).speech(model),
    video: videoWith(async (model, settings) =>
      createGateway(settings).video(model),
    ),
  },
} satisfies Partial<Record<ProviderName, Service>>;

type ServiceName = keyof typeof SERVICES;
const SERVICE_NAMES = Object.keys(SERVICES) as ServiceName[];

const serviceOf = (name: ServiceName): Service => SERVICES[name];
const keyNameOf = (name: ServiceName): string => providerInfo(name).keyName!;

/** Music and sounds are made by models for speech. */
const makerOf = (kind: MediaKind): "image" | "speech" | "video" =>
  kind === "image" || kind === "video" ? kind : "speech";

/** The setting that names another model, written like AI_MODEL. */
export const mediaVariable = (kind: MediaKind): string =>
  `${kind.toUpperCase()}_MODEL`;

export type MediaModel = {
  provider: ServiceName;
  label: string;
  model: string;
  settings: Settings;
};

function mediaModel(
  env: Environment,
  provider: ServiceName,
  model: string,
): MediaModel {
  const keyName = keyNameOf(provider);
  const apiKey = readVariable(env, keyName);
  if (!apiKey)
    throw new Error(`${keyName} is not set, which ${provider}:${model} needs.`);
  const urlName = `${provider.toUpperCase()}_BASE_URL`;
  const url = readVariable(env, urlName);
  return {
    provider,
    label: serviceOf(provider).label,
    model,
    settings: {
      apiKey,
      baseURL: url && checkedUrl(urlName, url),
      fetch: monitoredFetch,
    },
  };
}

/** The model that the user chose. Throws if it cannot be used. */
function chosenModel(env: Environment, kind: MediaKind, value: string) {
  const variable = mediaVariable(kind);
  const [, prefix = "", model] = /^([a-z]+):(.+)$/.exec(value) ?? [];
  const provider = SERVICE_NAMES.find((name) => name === prefix);
  if (!provider || !serviceOf(provider)[makerOf(kind)])
    throw new Error(
      `${variable} must be <provider>:<model>, with one of these providers: ${SERVICE_NAMES.filter(
        (name) => serviceOf(name)[makerOf(kind)],
      ).join(", ")}.`,
    );
  return mediaModel(env, provider, model);
}

/** What makes this kind of media, or undefined if there is no key for it. */
export function findMediaModel(
  env: Environment,
  kind: MediaKind,
): MediaModel | undefined {
  const chosen = readVariable(env, mediaVariable(kind));
  if (chosen) return chosenModel(env, kind, chosen);
  for (const provider of SERVICE_NAMES) {
    const model = serviceOf(provider).models[kind];
    if (model && readVariable(env, keyNameOf(provider)))
      return mediaModel(env, provider, model);
  }
  return undefined;
}

export type MediaRequest = {
  kind: MediaKind;
  text: string;
  /** The ending of the file, such as "png". */
  format: string;
  shape?: Shape;
  seconds?: number;
  voice?: string;
  style?: string;
  /** A picture to change, or to start a video with. */
  from?: Uint8Array;
};

export type MadeMedia = {
  bytes: Uint8Array;
  mediaType: string;
  warnings: CallWarning[];
};

const VIDEO_POLL_MS = 5_000;

export type MakeOptions = {
  signal: AbortSignal;
  timeoutMs: number;
  /** How often to ask whether a video is ready. */
  pollMs: number;
};

/** Never tried again by itself, because an attempt that failed can cost money. */
export async function makeMedia(
  { provider, model, settings }: MediaModel,
  request: MediaRequest,
  {
    signal,
    timeoutMs,
    pollMs = VIDEO_POLL_MS,
  }: Omit<MakeOptions, "pollMs"> & { pollMs?: number },
): Promise<MadeMedia> {
  const { kind, text, format, shape, seconds, voice, style, from } = request;
  const service = serviceOf(provider);
  const common = { maxRetries: 0, abortSignal: signal };

  if (kind === "image") {
    const isOpenAI = provider === "openai" || model.startsWith("openai/");
    const { image, warnings } = await generateImage({
      ...common,
      model: await service.image!(model, settings),
      prompt: from ? { text, images: [from] } : text,
      ...(shape &&
        (isOpenAI ? { size: SIZES[shape] } : { aspectRatio: RATIOS[shape] })),
      ...(isOpenAI && {
        providerOptions: {
          openai: { outputFormat: format === "jpg" ? "jpeg" : format },
        },
      }),
    });
    return { bytes: image.uint8Array, mediaType: image.mediaType, warnings };
  }

  if (kind === "video") {
    // Bun ends a request without an answer after 5 minutes. `signal` has the limit here.
    const patient = Object.assign(
      (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
        settings.fetch(input, { ...init, timeout: false } as RequestInit),
      { preconnect: settings.fetch.preconnect },
    );
    return service.video!(model, { ...settings, fetch: patient }, request, {
      signal,
      timeoutMs,
      pollMs,
    });
  }

  const { audio, warnings } = await generateSpeech({
    ...common,
    model: await service.speech!(model, settings),
    text,
    outputFormat: format,
    ...(voice && { voice }),
    ...(style && { instructions: style }),
    ...(seconds && {
      providerOptions: {
        elevenlabs:
          kind === "music"
            ? { musicLengthMs: Math.round(seconds * 1_000) }
            : { durationSeconds: seconds },
      },
    }),
  });
  return { bytes: audio.uint8Array, mediaType: audio.mediaType, warnings };
}
