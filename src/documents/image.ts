import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { findProgram } from "../outside-programs";

/** What some providers accept for one image, after its encoding as text. */
const MAX_IMAGE_BYTES = 3_750_000;
/** Models see no more than this anyway, and some refuse much larger ones. */
const MAX_IMAGE_SIDE = 2_000;
export const MAX_FILE_BYTES = 15_000_000;
/** The interface stands still meanwhile, so this must not take long. */
const HELPER_TIMEOUT_MS = 5_000;

/** Those that only the system can turn into one that models know. */
export const OTHER_IMAGES = /^\.(heic|heif|tiff?|bmp|avif)$/i;

/** Whether the name is that of an image. SVG is text. */
export const isImageName = (path: string): boolean =>
  /^\.(png|jpe?g|gif|webp)$/i.test(extname(path)) ||
  OTHER_IMAGES.test(extname(path));

/** In base64. */
export type Image = { mediaType: string; data: string };

/** Runs a program of the system. Returns undefined if it is missing or fails. */
export function run([name = "", ...args]: string[]): Buffer | undefined {
  const program = findProgram(name);
  if (!program) return undefined;
  try {
    const { success, stdout } = Bun.spawnSync([program, ...args], {
      stdin: "ignore",
      stderr: "ignore",
      timeout: HELPER_TIMEOUT_MS,
    });
    return success ? stdout : undefined;
  } catch {
    return undefined;
  }
}

export function withFolder<T>(use: (folder: string) => T): T {
  const folder = mkdtempSync(join(tmpdir(), "raharness-"));
  try {
    return use(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Looks at the contents: the ending of a name can be wrong. */
export function mediaTypeOf(bytes: Buffer): string | undefined {
  const start = bytes.toString("latin1", 0, 12);
  if (start.startsWith("\x89PNG")) return "image/png";
  if (start.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (start.startsWith("GIF8")) return "image/gif";
  if (/^RIFF[^]{4}WEBP/.test(start)) return "image/webp";
  if (start.startsWith("%PDF-")) return "application/pdf";
  return undefined;
}

/** The longer side of an image, if the system can tell. */
function longerSide(path: string): number {
  if (process.platform !== "darwin") return 0;
  const sizes = run(["sips", "-g", "pixelWidth", "-g", "pixelHeight", path]);
  const sides = String(sizes ?? "").matchAll(/pixel(?:Width|Height): (\d+)/g);
  return Math.max(0, ...Array.from(sides, ([, side]) => Number(side)));
}

/** Makes an image smaller, or a kind that every provider knows. macOS only. */
function convertImage(path: string, side: number, format: "png" | "jpeg") {
  if (process.platform !== "darwin") return undefined;
  return withFolder((folder) => {
    const target = join(folder, `image.${format}`);
    // It would also make small ones larger.
    const size = side > MAX_IMAGE_SIDE ? ["-Z", String(MAX_IMAGE_SIDE)] : [];
    const options = ["-s", "format", format, ...size];
    return run(["sips", ...options, path, "--out", target])
      ? readFileSync(target)
      : undefined;
  });
}

export function imageContent(path: string, original: Buffer): Image {
  const side = longerSide(path);
  const isKnown = mediaTypeOf(original) !== undefined;
  const fits = (bytes: Buffer) => bytes.length <= MAX_IMAGE_BYTES;
  let bytes: Buffer | undefined = original;
  if (!isKnown || side > MAX_IMAGE_SIDE || !fits(original)) {
    const png = convertImage(path, side, "png");
    bytes = png && fits(png) ? png : convertImage(path, side, "jpeg");
    // Rather a large one than none, if it is accepted as it is.
    if (!bytes && isKnown) bytes = original;
  }
  const mediaType = bytes && mediaTypeOf(bytes);
  if (!bytes || !mediaType)
    throw new Error("this kind of image cannot be read here. Use PNG or JPEG");
  if (!fits(bytes)) throw new Error("this image is too large");
  return { mediaType, data: bytes.toString("base64") };
}
