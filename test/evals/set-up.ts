/// <reference types="bun" />

import { join } from "node:path";
import { documentText, makeDocument } from "../../src/documents/convert";
import { documentFormat } from "../../src/documents/format";

/** Writes the files of a task. Documents are given as Markdown, and made from it. */
export async function setUp(
  folder: string,
  files: Record<string, string | null>,
): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    if (content === null) continue;
    const format = documentFormat(path);
    await Bun.write(
      join(folder, path),
      format ? await makeDocument(format, content) : content,
    );
  }
}

/** The text of a file, also of a document. Undefined if there is none. */
export async function textOf(path: string): Promise<string | undefined> {
  const file = Bun.file(path);
  if (!(await file.exists())) return undefined;
  const format = documentFormat(path);
  return format ? documentText(format, await file.bytes()) : file.text();
}
