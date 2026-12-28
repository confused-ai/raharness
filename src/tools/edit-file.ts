import { z } from "zod";
import { refuseDocument } from "../documents/format";
import { errorMessage } from "../errors";
import { hideSecrets } from "../secrets";
import { changedLines } from "./changed-lines";
import { formatChangedFile } from "./format";
import type { KnownFiles } from "./known-files";
import { syntaxNote } from "./syntax";
import { editText, type EditedText } from "./text-edit";
import { defineTool, flag, nonEmptyText, text } from "./tool";
import { resolveWritePath } from "./workspace-paths";
import { writeAtomically } from "./write-atomically";

export const MAX_EDIT_BYTES = 2_000_000;
/** After this many failures in a row, writing a short file again is easier. */
const FAILURES_BEFORE_REWRITE = 2;
const MAX_REWRITE_LINES = 150;

const input = z.object({
  path: nonEmptyText("Relative file path."),
  old_text: nonEmptyText(
    "Exact text to replace, including whitespace. Must be unique in the file unless replace_all is set.",
  ),
  new_text: text("Replacement text. Empty to delete old_text."),
  replace_all: flag(
    "Replace every occurrence instead of one. Default false.",
  ).optional(),
});

/** Decodes strictly and keeps a byte order mark, so that nothing else changes. */
function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    throw new Error("File is not valid UTF-8 text.");
  }
}

type PlannedEdit = EditedText & { target: string; before: string };

/** Makes the edit in memory. Throws an error for the model if it cannot be made. */
async function planEdit(
  { path, old_text, new_text, replace_all }: z.output<typeof input>,
  files: KnownFiles | undefined,
): Promise<PlannedEdit> {
  refuseDocument(path);
  const target = await resolveWritePath(path);
  const file = Bun.file(target);
  if (file.size > MAX_EDIT_BYTES)
    throw new Error(
      `File is too large to edit (over ${MAX_EDIT_BYTES} bytes).`,
    );
  const bytes = await file.bytes();
  files?.check(target, bytes, path, "edit");
  const before = decodeUtf8(bytes);
  try {
    const edited = editText(before, {
      oldText: old_text,
      newText: new_text,
      replaceAll: replace_all,
    });
    return { ...edited, target, before };
  } catch (error) {
    const lines = before.split("\n").length;
    const rewrite =
      files &&
      files.editFailed(target) >= FAILURES_BEFORE_REWRITE &&
      lines <= MAX_REWRITE_LINES
        ? `\nSeveral edits of this file have failed. It is short: send all of it with write_file instead.`
        : "";
    throw new Error(hideSecrets(errorMessage(error)) + rewrite);
  }
}

export const editFile = defineTool({
  name: "edit_file",
  description:
    "Replace text in an existing UTF-8 file under the current working directory. Read the file or search for the lines first: old_text must match them, and be unique unless replace_all is set. Prefer this over write_file for changes to existing files. Returns the changed lines.",
  input,
  effect: ({ path }) => ({ kind: "write-file", path }),
  approvalReason: async (edit, context) => {
    // Nobody is asked about an edit that cannot be made.
    await planEdit(edit, context?.files);
    return "Changes this file.";
  },
  run: async (edit, { files, signal, timeoutMs }) => {
    const planned = await planEdit(edit, files);
    const { target, before, text: edited, count, ignored } = planned;
    await writeAtomically(target, edited);
    const { text: after, by } = await formatChangedFile(
      { path: target, before, after: edited },
      { files, signal, timeoutMs },
    );
    files?.edited(target, before, after);
    const despite = ignored ? ` old_text differed in ${ignored}.` : "";
    return [
      `Replaced ${count} occurrence${count === 1 ? "" : "s"}.${despite}`,
      by && `Then ${by} formatted the file. It now has these lines:`,
      hideSecrets(changedLines(before, after)),
      syntaxNote(target, before, after),
    ]
      .filter(Boolean)
      .join("\n");
  },
});
