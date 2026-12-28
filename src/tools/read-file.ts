import { z } from "zod";
import { MAX_DOCUMENT_BYTES, documentText } from "../documents/convert";
import { documentFormat } from "../documents/format";
import { MAX_FILE_BYTES, imageContent, isImageName } from "../documents/image";
import { containsSecret, isSensitivePath } from "../secrets";
import { outline } from "./definitions";
import { MAX_EDIT_BYTES } from "./edit-file";
import { MAX_TOOL_OUTPUT_CHARS, dropCutCharacter } from "./output";
import {
  defineTool,
  nonEmptyText,
  positiveInteger,
  type ToolContext,
} from "./tool";
import { resolveReadPath } from "./workspace-paths";

const MAX_SECRET_SCAN_BYTES = 2_000_000;
const NEWLINE = 0x0a;
const MAY_HOLD_SECRETS =
  "This file may contain secrets. Its contents will be sent to the model.";

/**
 * The contents of a file from a line on. Lines before it are skipped by looking
 * for newline bytes, which is much cheaper than decoding them.
 */
async function* bytesFromLine(
  source: Blob,
  offset: number,
): AsyncGenerator<Uint8Array> {
  let lineNumber = 1;
  let lastByte = NEWLINE;
  let found = offset === 1;
  for await (const chunk of source.stream()) {
    if (chunk.includes(0))
      throw new Error("This is a binary file or not UTF-8; it cannot be read.");
    let start = 0;
    while (lineNumber < offset) {
      const newline = chunk.indexOf(NEWLINE, start);
      if (newline < 0) break;
      lineNumber++;
      start = newline + 1;
    }
    lastByte = chunk.at(-1) ?? lastByte;
    if (lineNumber < offset || start === chunk.length) continue;
    found = true;
    yield chunk.subarray(start);
  }
  if (!found) {
    const lines = lineNumber - (lastByte === NEWLINE ? 1 : 0);
    throw new Error(
      `Offset ${offset} is past the end: the file has ${lines} lines.`,
    );
  }
}

type PageOptions = { offset?: number; limit?: number; maxChars?: number };

/** The file itself, or for a document such as .docx the text that is in it. */
async function readable(path: string, signal?: AbortSignal): Promise<Blob> {
  const file = Bun.file(path);
  const format = documentFormat(path);
  if (!format || file.size === 0) return file;
  // Checked before reading, because all of it goes into memory.
  if (file.size > MAX_DOCUMENT_BYTES)
    throw new Error(
      `The document has over ${MAX_DOCUMENT_BYTES / 1_000_000} MB, which is too much to read.`,
    );
  return new Blob([await documentText(format, await file.bytes(), signal)]);
}

/** Has the agent see an image, and returns what stands for it as text. */
async function showImage(
  path: string,
  realFile: string,
  attach: ToolContext["attach"],
): Promise<string> {
  const file = Bun.file(realFile);
  if (!attach) throw new Error("Images cannot be shown here.");
  if (file.size > MAX_FILE_BYTES)
    throw new Error(
      `The image has over ${MAX_FILE_BYTES / 1_000_000} MB, which is too much.`,
    );
  const image = imageContent(realFile, Buffer.from(await file.bytes()));
  attach({ label: `[Image: ${path}]`, ...image });
  return `[Image: ${path}] comes after the results.`;
}

/** `next` is the first line that did not fit, if there is one. */
type Page = { text: string; next?: number };

export const readFilePage = async (
  source: Blob,
  options: PageOptions,
): Promise<string> => (await readPage(source, options)).text;

/** Reads whole lines from `offset` on, stopping as soon as the page is full. */
async function readPage(
  source: Blob,
  {
    offset = 1,
    limit = Infinity,
    maxChars = MAX_TOOL_OUTPUT_CHARS,
  }: PageOptions,
): Promise<Page> {
  // Only the first line of the file can start with a byte order mark.
  const decoder = new TextDecoder("utf-8", { ignoreBOM: offset > 1 });
  let output = "";
  let linesShown = 0;
  let line = "";
  let firstLineCut = false;

  // Keeps only what could be shown, so a file with one huge line stays cheap.
  const extendLine = (text: string): void => {
    line += text.slice(0, maxChars + 1 - line.length);
  };
  /** Adds the finished line to the page. Returns false if it does not fit. */
  const finishLine = (ending: string): boolean => {
    const isFull =
      linesShown === limit || output.length + line.length > maxChars;
    if (isFull && linesShown > 0) return false;
    if (line.length > maxChars) {
      firstLineCut = true;
      line = dropCutCharacter(line.slice(0, maxChars));
    }
    output += line + ending;
    linesShown++;
    line = "";
    return true;
  };
  const page = (hasMore: boolean): Page => {
    const notes: string[] = [];
    if (firstLineCut)
      notes.push(`line ${offset} is longer than ${maxChars} characters`);
    if (hasMore)
      notes.push(
        `more lines follow, continue with offset ${offset + linesShown}`,
      );
    if (notes.length === 0) return { text: output };
    return {
      text: `${output}${output.endsWith("\n") ? "" : "\n"}[truncated: ${notes.join("; ")}]`,
      next: hasMore ? offset + linesShown : undefined,
    };
  };

  for await (const chunk of bytesFromLine(source, offset)) {
    const [first, ...rest] = decoder
      .decode(chunk, { stream: true })
      .split("\n");
    extendLine(first);
    for (const piece of rest) {
      if (!finishLine("\n")) return page(true);
      extendLine(piece);
    }
  }
  extendLine(decoder.decode());
  // A newline at the end of the file does not start another line.
  return page(line !== "" && !finishLine(""));
}

export const readFile = defineTool({
  name: "read_file",
  readOnly: true,
  description:
    "Read a UTF-8 file under the current working directory, one page at a time. Of .docx, .pptx, .xlsx and .pdf files you get the text. Images, such as screenshots, are shown to you. When more follows, the output ends with a [truncated] note that gives the offset of the next page, and for code what is defined further down. Files that may hold secrets require user approval.",
  input: z.object({
    path: nonEmptyText("Relative file path."),
    offset: positiveInteger(
      "First line to read, counting from 1. Default 1.",
    ).optional(),
    limit: positiveInteger(
      "Most lines to read. Default: as many as fit.",
    ).optional(),
  }),
  effect: ({ path }) => ({ kind: "read-file", path }),
  approvalReason: async ({ path, offset, limit }) => {
    // Check the real file too, so a symbolic link cannot hide a secret.
    const realFile = await resolveReadPath(path);
    if (isImageName(realFile))
      return isSensitivePath(path) || isSensitivePath(realFile)
        ? MAY_HOLD_SECRETS
        : undefined;
    const source = await readable(realFile);
    const mayHoldSecrets =
      isSensitivePath(path) ||
      isSensitivePath(realFile) ||
      containsSecret(await readFilePage(source, { offset, limit })) ||
      containsSecret(await source.slice(0, MAX_SECRET_SCAN_BYTES).text());
    return mayHoldSecrets ? MAY_HOLD_SECRETS : undefined;
  },
  run: async (
    { path, offset, limit },
    { maxOutputChars, files, signal, attach },
  ) => {
    const realFile = await resolveReadPath(path);
    if (isImageName(realFile)) return showImage(path, realFile, attach);
    const file = Bun.file(realFile);
    // Taken first: if the file changes meanwhile, it must be read again.
    const version =
      files && (documentFormat(realFile) || file.size <= MAX_EDIT_BYTES)
        ? await file.bytes()
        : undefined;
    const { text, next } = await readPage(await readable(realFile, signal), {
      offset,
      limit,
      maxChars: maxOutputChars,
    });
    if (version) files?.saw(realFile, version);
    // Only with the first page: later ones would list the same again.
    const isStart = (offset ?? 1) === 1 && limit === undefined;
    if (next === undefined || !isStart || file.size > MAX_EDIT_BYTES)
      return text;
    const rest = outline(realFile, await file.text(), next);
    return rest ? `${text}\n[Defined further down:\n${rest}]` : text;
  },
});
