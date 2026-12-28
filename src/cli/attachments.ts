import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, extname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_FILE_BYTES,
  OTHER_IMAGES,
  imageContent,
  mediaTypeOf,
  run,
  withFolder,
} from "../documents/image";
import { isWithin } from "../paths";
import { withoutControls } from "../printable";
import { containsSecret, isSensitivePath } from "../secrets";
import type { Attachment } from "../types";

const MAX_TEXT_CHARS = 100_000;
const MAX_NAME_CHARS = 40;
const MAY_HAVE_SECRETS = "it may contain secrets";

const DOCUMENTS = /^\.(docx?|rtf|odt)$/i;
/** Files that belong to a message as they are, not as a path to read. */
export const ONLY_ATTACHED =
  /\.(png|jpe?g|gif|webp|heic|heif|tiff?|bmp|avif|pdf|docx?|rtf|odt)$/i;

type Content = { text: string } | { mediaType: string; data: string };

/** A file that was read, before it has a label. */
export type LoadedFile = {
  kind: "Image" | "PDF" | "File";
  name?: string;
  content: Content;
};

function textContent(path: string, bytes: Buffer): Content {
  const isDocument = DOCUMENTS.test(extname(path));
  const contents = isDocument
    ? run(["textutil", "-convert", "txt", "-stdout", path])
    : bytes;
  let text: string;
  try {
    if (!contents || contents.includes(0)) throw new Error("Not a text.");
    text = new TextDecoder("utf-8", { fatal: true }).decode(contents);
  } catch {
    throw new Error("this kind of file cannot be read");
  }
  if (containsSecret(text)) throw new Error(MAY_HAVE_SECRETS);
  if (text.length > MAX_TEXT_CHARS)
    throw new Error(
      `it is longer than ${MAX_TEXT_CHARS.toLocaleString("en")} characters`,
    );
  return { text };
}

/** Reads a file for a message. The error says why that is not possible. */
export function loadFile(path: string): LoadedFile {
  const name = basename(path);
  if (isSensitivePath(path)) throw new Error(MAY_HAVE_SECRETS);
  if (statSync(path).size > MAX_FILE_BYTES)
    throw new Error(`it is larger than ${MAX_FILE_BYTES / 1_000_000} MB`);
  const bytes = readFileSync(path);
  const mediaType = mediaTypeOf(bytes);
  if (mediaType === "application/pdf")
    return {
      kind: "PDF",
      name,
      content: { mediaType, data: bytes.toString("base64") },
    };
  if (mediaType || OTHER_IMAGES.test(extname(path)))
    return { kind: "Image", name, content: imageContent(path, bytes) };
  return { kind: "File", name, content: textContent(path, bytes) };
}

/** What stands for a file in the input box and in the message. */
export function labelOf({ kind, name }: LoadedFile, number: number): string {
  const shown = withoutControls(name ?? "")
    .replace(/[[\]\n]/g, " ")
    .trim();
  const short =
    shown.length > MAX_NAME_CHARS
      ? `${shown.slice(0, MAX_NAME_CHARS - 9)}…${shown.slice(-8)}`
      : shown;
  return `[${kind} #${number}${short ? `: ${short}` : ""}]`;
}

/** Leaves only the names of the files, which are the words of the user. */
export const withoutLabels = (text: string): string =>
  text.replace(/\[(?:Image|PDF|File) #\d+(?:: ([^\]]*))?\]/g, "$1");

export const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** A path as terminals write it: with quotes, backslashes, or as a URL. */
function plainPath(written: string): string {
  if (written.startsWith("file://"))
    try {
      return fileURLToPath(written);
    } catch {
      return "";
    }
  const path = written.replace(
    /\\(.)|'([^']*)'|"([^"]*)"/g,
    (_, escaped, single, double) => escaped ?? single ?? double,
  );
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

/**
 * The files that were dropped on the terminal, which pastes their paths then.
 * Undefined if the text is anything else.
 */
export function droppedFiles(text: string): string[] | undefined {
  const pasted = text.trim();
  if (!/^['"]?(\/|~\/|file:\/\/)/.test(pasted)) return undefined;
  const whole = pasted.startsWith("file:") ? plainPath(pasted) : pasted;
  if (isFile(whole)) return [whole];
  // Only these separate paths: macOS puts other kinds of spaces in names.
  const parts = pasted.match(/(?:\\.|'[^']*'|"[^"]*"|[^ \t\r\n\\'"])+/g) ?? [];
  const paths = parts.map(plainPath);
  return paths.every((path) => isAbsolute(path) && isFile(path))
    ? paths
    : undefined;
}

/** The path for a file that the agent can read by itself, else undefined. */
export function workspacePath(path: string): string | undefined {
  if (ONLY_ATTACHED.test(path)) return undefined;
  const root = realpathSync(process.cwd());
  const real = realpathSync(path);
  return isWithin(root, real) ? relative(root, real) : undefined;
}

// Copied files come first: they bring a picture of their icon along.
const READ_CLIPBOARD = `
ObjC.import("AppKit");
function run([target]) {
  const board = $.NSPasteboard.generalPasteboard;
  const files = (board.pasteboardItems.js || [])
    .map((item) => ObjC.unwrap(item.stringForType("public.file-url")))
    .filter(Boolean)
    .map((url) => ObjC.unwrap($.NSURL.URLWithString(url).filePathURL.path));
  if (files.length > 0) return JSON.stringify(files);
  let data = board.dataForType("public.png");
  if (data.isNil()) {
    const tiff = board.dataForType("public.tiff");
    if (!tiff.isNil())
      data = $.NSBitmapImageRep.imageRepWithData(tiff)
        .representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
  }
  if (!data.isNil()) data.writeToFileAtomically(target, true);
  return "[]";
}`;

export type Clipboard = { paths: string[]; image?: LoadedFile };

/** The files or the image that were copied. Terminals only paste text. */
export function readClipboard(): Clipboard {
  return withFolder((folder) => {
    const target = join(folder, "image.png");
    if (process.platform === "darwin") {
      const command = ["osascript", "-l", "JavaScript", "-e", READ_CLIPBOARD];
      const paths = JSON.parse(String(run([...command, target]) || "[]"));
      if (paths.length > 0) return { paths: paths.filter(isFile) };
    } else {
      const image =
        run(["wl-paste", "--type", "image/png"]) ??
        run(["xclip", "-selection", "clipboard", "-t", "image/png", "-o"]);
      if (image?.length) writeFileSync(target, image);
    }
    if (!isFile(target)) return { paths: [] };
    return { paths: [], image: { ...loadFile(target), name: undefined } };
  });
}
