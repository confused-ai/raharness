import { mkdir } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { z } from "zod";
import { MAX_FILE_BYTES, imageContent, mediaTypeOf } from "../documents/image";
import { errorMessage } from "../errors";
import { toModelError } from "../model/errors";
import {
  MEDIA_KINDS,
  SHAPES,
  findMediaModel,
  makeMedia,
  mediaVariable,
  type MediaKind,
  type MediaModel,
} from "../model/media";
import { containsSecret, isSensitivePath } from "../secrets";
import type { Environment } from "../settings";
import { systemVoice, type SystemVoice } from "./system-voice";
import { defineTool, nonEmptyText, type Tool, type ToolContext } from "./tool";
import { resolveReadPath, resolveWritePath } from "./workspace-paths";
import { writeAtomically } from "./write-atomically";

/** The shortest limit for speech that a provider has. */
const MAX_TEXT_CHARS = 4_000;
/** A model works on a video for minutes. */
const TIMEOUT_MS: Record<MediaKind, number> = {
  image: 5 * 60_000,
  speech: 3 * 60_000,
  music: 5 * 60_000,
  sound: 3 * 60_000,
  video: 15 * 60_000,
};
const PROGRESS_MS = 1_000;

const AUDIO = ["mp3", "wav"];
const FORMATS: Record<MediaKind, string[]> = {
  image: ["png", "jpg", "webp"],
  speech: AUDIO,
  music: AUDIO,
  sound: AUDIO,
  video: ["mp4"],
};

const ENDINGS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
};

const NAMES: Record<MediaKind, string> = {
  image: "image",
  speech: "spoken audio",
  music: "music",
  sound: "sound",
  video: "video",
};

type Maker = MediaModel | "system" | Error;
const LOCAL_VOICE = "the voice of this computer";

/** Known before anything is paid for. */
function formatsOf(kind: MediaKind, maker: Maker): string[] {
  const onlyWav =
    maker === "system" ||
    (kind === "speech" &&
      !(maker instanceof Error) &&
      /gemini/.test(maker.model));
  return onlyWav ? ["wav"] : FORMATS[kind];
}

function formatOf(kind: MediaKind, path: string, maker: Maker): string {
  const ending = extname(path).slice(1).toLowerCase().replace("jpeg", "jpg");
  const formats = formatsOf(kind, maker);
  if (!formats.includes(ending))
    throw new Error(
      `For ${kind}, the path must end with ${formats.map((each) => `.${each}`).join(", ")}.`,
    );
  return ending;
}

/** Nothing is ever replaced, because it cannot be made again the same way. */
async function newFile(name: string): Promise<string> {
  const path = await resolveWritePath(name);
  if (await Bun.file(path).exists())
    throw new Error(`${name} exists already. Choose another name.`);
  return path;
}

/** Writes with the ending that fits, under a name that is free. */
async function save(
  name: string,
  bytes: Uint8Array,
  ending: string,
): Promise<string> {
  const stem = basename(name, extname(name));
  const isRight =
    extname(name).slice(1).toLowerCase().replace("jpeg", "jpg") === ending;
  for (let count = 1; ; count++) {
    const free = join(
      dirname(name),
      `${stem}${count > 1 ? `-${count}` : ""}${isRight ? extname(name) : `.${ending}`}`,
    );
    const path = await resolveWritePath(free);
    if (await Bun.file(path).exists()) continue;
    await mkdir(dirname(path), { recursive: true });
    await writeAtomically(path, bytes);
    return free;
  }
}

/** The picture that a call starts from. It goes to the provider. */
async function readPicture(name: string): Promise<Uint8Array> {
  const path = await resolveReadPath(name);
  if (isSensitivePath(name) || isSensitivePath(path))
    throw new Error(`${name} may hold secrets, so it is not sent.`);
  const file = Bun.file(path);
  if (file.size > MAX_FILE_BYTES)
    throw new Error(`${name} has over ${MAX_FILE_BYTES / 1_000_000} MB.`);
  const bytes = await file.bytes();
  const type = mediaTypeOf(Buffer.from(bytes));
  if (!type || !["image/png", "image/jpeg", "image/webp"].includes(type))
    throw new Error(`${name} must be a PNG, JPEG or WebP picture.`);
  return bytes;
}

/** Keeps the user informed, because nothing else shows that it still works. */
function showProgress(
  kind: MediaKind,
  onOutput: ToolContext["onOutput"],
): Disposable {
  const start = Date.now();
  const timer = setInterval(
    () =>
      onOutput?.([
        `Making the ${NAMES[kind]}: ${Math.round((Date.now() - start) / 1_000)} s`,
      ]),
    PROGRESS_MS,
  );
  return { [Symbol.dispose]: () => clearInterval(timer) };
}

function failure(error: unknown, { label, model }: MediaModel): Error {
  const { status, message } = toModelError(error);
  const hint =
    status === 401 || status === 403
      ? " The user should check the key, and that it may use this model."
      : status === 404
        ? " This key may not have the model."
        : status === 429
          ? " Too many requests, or no credit left. Ask the user before trying again."
          : "";
  return new Error(`${label} (${model}) failed. ${message}${hint}`);
}

type Options = {
  voice?: SystemVoice;
  timeouts?: Record<MediaKind, number>;
  pollMs?: number;
};

/** Undefined if nothing can be made, so that no agent plans with it. */
export function createMediaTool(
  env: Environment,
  { voice: localVoice, timeouts = TIMEOUT_MS, pollMs }: Options = {
    voice: systemVoice(),
  },
): Tool | undefined {
  const makers = new Map<MediaKind, Maker>();
  for (const kind of MEDIA_KINDS)
    try {
      const model = findMediaModel(env, kind);
      if (model) makers.set(kind, model);
      else if (kind === "speech" && localVoice) makers.set(kind, "system");
    } catch (error) {
      // Said when it is needed, not at every start.
      makers.set(kind, new Error(errorMessage(error)));
    }
  if (makers.size === 0) return undefined;
  const kinds = [...makers.keys()];

  const makerOf = (kind: MediaKind): MediaModel | "system" => {
    const maker = makers.get(kind);
    if (maker instanceof Error) throw maker;
    if (maker) return maker;
    throw new Error(
      `There is no key for ${kind}. Only the user can add one: a key for a provider that makes it, or ${mediaVariable(kind)}. Possible now: ${kinds.join(", ")}.`,
    );
  };

  return defineTool({
    name: "create_media",
    description: `Make a new file with AI: ${[...makers]
      .map(
        ([kind, maker]) =>
          `${NAMES[kind]} (${formatsOf(kind, maker)
            .map((each) => `.${each}`)
            .join(", ")})`,
      )
      .join(
        ", ",
      )}. Each call can cost the user money, a video the most, so get the prompt right first and make one at a time until the user likes the direction. For charts, diagrams and exact text, write SVG or HTML instead. Requires user approval.`,
    input: z.object({
      kind: z
        .enum(MEDIA_KINDS, `must be one of: ${MEDIA_KINDS.join(", ")}.`)
        .describe("What to make. sound is a short sound effect."),
      path: nonEmptyText("Relative path of the new file."),
      text: nonEmptyText(
        "For speech: the exact words to say. Otherwise: a description of what to make. It is sent to the provider.",
      ).max(MAX_TEXT_CHARS, `must have at most ${MAX_TEXT_CHARS} characters.`),
      shape: z
        .enum(SHAPES, `must be one of: ${SHAPES.join(", ")}.`)
        .optional()
        .describe("Of an image or video. tall is for phones."),
      seconds: z
        .number("must be a number.")
        .min(0.5, "must be at least 0.5.")
        .max(600, "must be at most 600.")
        .optional()
        .describe(
          "Length of a video, music or sound. Most video models make 4 to 10 seconds.",
        ),
      voice: z
        .string("must be a string.")
        .optional()
        .describe("For speech: the name of a voice that the provider has."),
      style: z
        .string("must be a string.")
        .optional()
        .describe("For speech: how to say it, such as calm and slow."),
      from: z
        .string("must be a string.")
        .optional()
        .describe(
          "Relative path of a picture: the one to change, or the first frame of a video.",
        ),
    }),
    effect: ({ path }) => ({ kind: "write-file", path }),
    approvalReason: async ({ kind, path, text, style = "", from }) => {
      const maker = makerOf(kind);
      formatOf(kind, path, maker);
      if (from && kind !== "image" && kind !== "video")
        throw new Error("from works only for an image or a video.");
      if (containsSecret(`${text}\n${style}`))
        throw new Error("The text contains a secret. Leave it out.");
      if (from) await readPicture(from);
      await newFile(path);
      return maker === "system"
        ? `Reads the text aloud into a new file with ${LOCAL_VOICE}. This is free.`
        : `Sends the text${from ? ` and the picture ${from}` : ""} to ${maker.label} and makes a new file with ${maker.model}. ${maker.label} charges for this.`;
    },
    run: async (input, { signal, onOutput, attach }) => {
      const { kind, path, text, shape, seconds, voice, style, from } = input;
      const maker = makerOf(kind);
      const format = formatOf(kind, path, maker);
      await newFile(path);
      const picture = from ? await readPicture(from) : undefined;
      const timeoutMs = timeouts[kind];
      const timeout = AbortSignal.timeout(timeoutMs);
      const either = signal ? AbortSignal.any([signal, timeout]) : timeout;
      using _ = showProgress(kind, onOutput);

      const make = async () => {
        if (maker === "system")
          return {
            bytes: await localVoice!(text, { voice, signal: either }),
            mediaType: "audio/wav",
            warnings: [],
          };
        try {
          return await makeMedia(
            maker,
            {
              ...{ kind, text, format, shape, seconds, voice, style },
              from: picture,
            },
            { signal: either, timeoutMs, pollMs },
          );
        } catch (error) {
          if (either.aborted) throw error;
          throw failure(error, maker);
        }
      };
      try {
        const { bytes, mediaType, warnings } = await make();
        const saved = await save(path, bytes, ENDINGS[mediaType] ?? format);
        if (kind === "image")
          try {
            const image = imageContent(
              await resolveReadPath(saved),
              Buffer.from(bytes),
            );
            attach?.({ label: `[Image: ${saved}]`, ...image });
          } catch {
            // The file is there, which is what counts.
          }
        const ignored = warnings.map((warning) =>
          "feature" in warning
            ? `${warning.feature}${warning.details ? ` (${warning.details})` : ""}`
            : warning.type === "other"
              ? warning.message
              : warning.type,
        );
        return [
          `Made ${saved} with ${maker === "system" ? LOCAL_VOICE : `${maker.model} from ${maker.label}`} (${Math.ceil(bytes.length / 1_000)} KB).`,
          extname(saved) !== extname(path)
            ? `It is not ${path}, because the model made another format.`
            : "",
          ignored.length > 0
            ? `Not fully followed: ${ignored.join("; ")}.`
            : "",
          kind === "image"
            ? "It comes after the results: check that it is what was asked for."
            : "",
        ]
          .filter(Boolean)
          .join(" ");
      } catch (error) {
        if (signal?.aborted)
          throw new Error(
            "Cancelled by user. The provider may still charge for it.",
          );
        if (timeout.aborted)
          throw new Error(
            `Nothing came within ${timeoutMs / 60_000} minutes. The provider may still charge for it, so ask the user before trying again.`,
          );
        throw error;
      }
    },
  });
}
