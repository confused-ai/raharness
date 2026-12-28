import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { refuseDocument } from "../documents/format";
import { hideSecrets } from "../secrets";
import { MAX_EDIT_BYTES } from "./edit-file";
import { changedLines } from "./changed-lines";
import { formatChangedFile } from "./format";
import type { KnownFiles } from "./known-files";
import { syntaxNote } from "./syntax";
import { defineTool, nonEmptyText, text } from "./tool";
import { resolveWritePath } from "./workspace-paths";
import { writeAtomically } from "./write-atomically";

/** Shorter files are often rewritten as a whole. */
const MIN_LINES_TO_COMPARE = 20;

type Target = { path: string; before: string | undefined };

/** Finds the file, and makes sure that the model knows what it would replace. */
async function findTarget(
  name: string,
  files: KnownFiles | undefined,
): Promise<Target> {
  refuseDocument(name);
  const path = await resolveWritePath(name);
  const file = Bun.file(path);
  if (!(await file.exists())) return { path, before: undefined };
  if (file.size > MAX_EDIT_BYTES)
    throw new Error(
      `Not changed: ${name} already exists and has over ${MAX_EDIT_BYTES} bytes. Write to another file.`,
    );
  const bytes = await file.bytes();
  if (bytes.length > 0) files?.check(path, bytes, name, "rewrite");
  return { path, before: new TextDecoder().decode(bytes) };
}

const lineCount = (content: string): number =>
  content.trimEnd().split("\n").length;

/** Models leave out parts by mistake ("the rest stays the same"). */
function lossNote(before = "", after: string): string | undefined {
  const [had, has] = [before, after].map(lineCount);
  if (had < MIN_LINES_TO_COMPARE || has * 2 > had) return undefined;
  return `The file had ${had} lines, and now it has ${has}. If that was not intended, add what is missing.`;
}

export const writeFile = defineTool({
  name: "write_file",
  description:
    "Create a UTF-8 file under the current working directory, or replace all of it. Read a file before you replace it. Missing folders are created. To change part of a file, use edit_file. Requires user approval.",
  input: z.object({
    path: nonEmptyText("Relative file path."),
    content: text("File contents."),
  }),
  effect: ({ path }) => ({ kind: "write-file", path }),
  approvalReason: async ({ path }, context) => {
    // Nobody is asked about a change that cannot be made.
    await findTarget(path, context?.files);
    return "Creates or replaces this file.";
  },
  run: async ({ path: name, content }, { files, signal, timeoutMs }) => {
    const { path, before } = await findTarget(name, files);
    await mkdir(dirname(path), { recursive: true });
    await writeAtomically(path, content);
    const { text, by } = await formatChangedFile(
      { path, before, after: content },
      { files, signal, timeoutMs },
    );
    files?.saw(path, text);
    files?.editWorked(path);
    const problem = syntaxNote(path, before, text);
    return [
      "File written.",
      by &&
        `Then ${by} formatted it, which changed:\n${hideSecrets(changedLines(content, text))}`,
      lossNote(before, content),
      problem && hideSecrets(problem),
    ]
      .filter(Boolean)
      .join("\n");
  },
});
