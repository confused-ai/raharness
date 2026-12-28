import { generateText } from "ai";
import { z } from "zod";
import type { MadeMedia, MakeOptions, MediaRequest, Settings } from "./media";

const BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
/** What Gemini Omni can make. It refuses another length. */
const SECONDS = { min: 3, max: 15 };

const fileState = z.object({ state: z.string().optional() });

/** Waits until the file is ready, and gets it. Google keeps a video as a file. */
async function download(
  link: URL,
  { apiKey, baseURL = BASE_URL, fetch }: Settings,
  { signal, pollMs }: MakeOptions,
): Promise<Uint8Array> {
  const id = /\/files\/([\w-]+)/.exec(link.pathname)?.[1];
  if (!id) throw new Error("Google sent no usable link to the video.");
  // Built here and not taken from the answer, so that the key goes only to Google.
  const file = `${baseURL.replace(/\/+$/, "")}/files/${id}`;
  const get = (url: string) =>
    fetch(url, {
      headers: { "x-goog-api-key": apiKey },
      redirect: "manual",
      signal,
    });
  const check = (response: Response) => {
    if (!response.ok)
      throw new Error(
        `The video is made, but getting it failed with status ${response.status}.`,
      );
    return response;
  };

  for (;;) {
    const response = await get(file);
    // The video is paid for, so a short problem of the server must not lose it.
    if (response.status !== 429 && response.status < 500) {
      const { state } = fileState.parse(await check(response).json());
      if (state === "ACTIVE") break;
      if (state === "FAILED")
        throw new Error("Google could not finish the video.");
    }
    await Bun.sleep(pollMs);
    signal.throwIfAborted();
  }

  const response = await get(`${file}:download?alt=media`);
  const next = response.headers.get("location");
  // Without the key, because this can be another server.
  return check(
    next ? await fetch(new URL(next, file), { signal }) : response,
  ).bytes();
}

/** Google makes videos with a model that answers with one, not with a model for video. */
export async function makeGoogleVideo(
  model: string,
  settings: Settings,
  { text, shape, seconds, from }: MediaRequest,
  options: MakeOptions,
): Promise<MadeMedia> {
  const { createGoogle } = await import("@ai-sdk/google");
  const length =
    seconds &&
    Math.min(SECONDS.max, Math.max(SECONDS.min, Math.round(seconds)));
  const { files, warnings } = await generateText({
    model: createGoogle(settings).interactions(model),
    maxRetries: 0,
    abortSignal: options.signal,
    messages: [
      {
        role: "user",
        content: [
          ...(from
            ? [{ type: "file" as const, data: from, mediaType: "image" }]
            : []),
          { type: "text", text },
        ],
      },
    ],
    providerOptions: {
      google: {
        // A video over 4 MB comes only as a link, for which it must be stored.
        store: true,
        responseFormat: [
          {
            type: "video",
            delivery: "uri",
            ...(shape && { aspectRatio: shape === "tall" ? "9:16" : "16:9" }),
            ...(length && { duration: `${length}s` }),
          },
        ],
      },
    },
    experimental_download: (links) =>
      Promise.all(
        links.map(async ({ url }) => ({
          data: await download(url, settings, options),
          mediaType: undefined,
        })),
      ),
  });
  const video = files.find(({ mediaType }) => mediaType.startsWith("video/"));
  if (!video)
    throw new Error("Google sent no video. It may not allow this description.");
  return {
    bytes: video.uint8Array,
    mediaType: video.mediaType,
    warnings: [
      ...(warnings ?? []),
      ...(shape === "square"
        ? [
            {
              type: "unsupported" as const,
              feature: "shape",
              details: "it is wide, because the model makes no square videos",
            },
          ]
        : []),
      ...(length !== seconds
        ? [
            {
              type: "unsupported" as const,
              feature: "seconds",
              details: `it has ${length} s, because the model makes whole seconds from ${SECONDS.min} to ${SECONDS.max}`,
            },
          ]
        : []),
    ],
  };
}
