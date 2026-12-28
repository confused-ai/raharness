import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { parseBlocks } from "../documents/blocks";
import { MAX_DOCUMENT_BYTES, makeDocument } from "../documents/convert";
import {
  DOCUMENT_FORMATS,
  documentFormat,
  formatName,
  type DocumentFormat,
} from "../documents/format";
import { MAX_FILE_BYTES } from "../documents/image";
import { pictureOf, type Picture } from "../documents/picture";
import { THEME_NAMES, type Look } from "../documents/theme";
import { errorCode } from "../errors";
import { isSensitivePath } from "../secrets";
import type { KnownFiles } from "./known-files";
import { defineTool, nonEmptyText } from "./tool";
import { resolveReadPath, resolveWritePath } from "./workspace-paths";
import { writeAtomically } from "./write-atomically";

function formatOf(path: string) {
  const format = documentFormat(path);
  if (!format)
    throw new Error(
      `The path must end with ${DOCUMENT_FORMATS.join(", ")}. For text files, use write_file.`,
    );
  return format;
}

/** The same rule as for write_file: only what the model knows can be replaced. */
async function findTarget(
  name: string,
  files: KnownFiles | undefined,
): Promise<string> {
  const path = await resolveWritePath(name);
  const file = Bun.file(path);
  if (!(await file.exists()) || file.size === 0) return path;
  if (file.size > MAX_DOCUMENT_BYTES)
    throw new Error(
      `Not changed: ${name} already exists and is too large to check. Write to another file.`,
    );
  files?.check(path, await file.bytes(), name, "rewrite");
  return path;
}

/** The rest of a document cannot be small if its images fill it. */
const MAX_PICTURE_BYTES = MAX_DOCUMENT_BYTES * 0.8;

async function readPicture(name: string): Promise<Picture> {
  if (/^[a-z][a-z0-9+.-]+:/i.test(name))
    throw new Error(
      `${name} is not a file in this folder. Only such files can be put into a document.`,
    );
  let path;
  try {
    path = await resolveReadPath(name);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
    // Markdown has no other way to write a space.
    const decoded = name.replaceAll("%20", " ");
    if (decoded !== name) return readPicture(decoded);
    throw new Error(`The image ${name} does not exist.`);
  }
  if (isSensitivePath(name) || isSensitivePath(path))
    throw new Error(`${name} may hold secrets, so it is not used.`);
  const file = Bun.file(path);
  if (file.size > MAX_FILE_BYTES)
    throw new Error(
      `The image ${name} has over ${MAX_FILE_BYTES / 1_000_000} MB. Make a smaller copy first.`,
    );
  return pictureOf(name, await file.bytes());
}

/** The images that the Markdown names, by their names. */
async function picturesIn(content: string): Promise<Map<string, Picture>> {
  const pictures = new Map<string, Picture>();
  if (!content.includes("![")) return pictures;
  let total = 0;
  for (const block of parseBlocks(content)) {
    if (block.kind !== "image" || pictures.has(block.path)) continue;
    const picture = await readPicture(block.path);
    total += picture.bytes.length;
    if (total > MAX_PICTURE_BYTES)
      throw new Error(
        `The images have over ${MAX_PICTURE_BYTES / 1_000_000} MB together. Make smaller copies first.`,
      );
    pictures.set(block.path, picture);
  }
  return pictures;
}

async function make(
  format: DocumentFormat,
  { content, theme, color }: { content: string } & Look,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const pictures = await picturesIn(content);
  return makeDocument(format, content, signal, { pictures, theme, color });
}

/** Made before the question, so that nobody is asked about one that fails. */
const made = new WeakMap<object, Uint8Array>();

export const createDocument = defineTool({
  name: "create_document",
  description:
    "Create a Word (.docx), PDF (.pdf), PowerPoint (.pptx) or Excel (.xlsx) file from Markdown, or replace all of one that you have read. In .pptx every # or ## heading starts a slide, and a > quote becomes the notes of the speaker. ### headings of the same slide become cards side by side, and an image or chart goes next to the text. A code block that starts with ```chart column (or bar, line, area, pie, doughnut) and holds a table of numbers is a chart in .pptx and a table elsewhere. ![what it shows](file.png 'caption') on its own line puts in a PNG or JPEG file. In .xlsx every heading starts a sheet with the one table below it, and a cell such as =SUM(B2:B9) is a formula. Requires user approval.",
  input: z.object({
    path: nonEmptyText("Relative file path. Its ending decides the format."),
    content: nonEmptyText("All of the content, as Markdown."),
    theme: z
      .enum(THEME_NAMES, `must be one of: ${THEME_NAMES.join(", ")}.`)
      .optional()
      .describe("Colors and fonts, not for .xlsx. Default: classic."),
    color: z
      .string("must be a string.")
      .regex(/^#[0-9a-f]{6}$/i, "must be like #7B2CBF.")
      .optional()
      .describe("The main color instead of that of the theme, like #7B2CBF."),
  }),
  effect: ({ path }) => ({ kind: "write-file", path }),
  approvalReason: async ({ path, ...input }, { files, call }) => {
    const format = formatOf(path);
    await findTarget(path, files);
    made.set(call, await make(format, input));
    return `Creates or replaces this ${formatName(format)} file.`;
  },
  run: async ({ path: name, ...input }, { files, call, signal }) => {
    const format = formatOf(name);
    const bytes =
      (call && made.get(call)) ?? (await make(format, input, signal));
    const path = await findTarget(name, files);
    await mkdir(dirname(path), { recursive: true });
    await writeAtomically(path, bytes);
    files?.saw(path, bytes);
    return [
      `${formatName(format)} file written.`,
      format === ".xlsx" && /\|\s*=/.test(input.content)
        ? "Formulas get their values when the file is opened, so read_file shows them without values."
        : "",
    ]
      .filter(Boolean)
      .join(" ");
  },
});
