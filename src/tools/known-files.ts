import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type { Attachment } from "../types";

export const versionOf = (content: string | Uint8Array): string =>
  Bun.hash(content).toString(36);

/**
 * Which version of each file the model has seen. One for each conversation, so
 * that a file is only changed by a model that knows what is in it now. Paths are
 * real, absolute paths.
 */
export class KnownFiles {
  private readonly versions = new Map<string, string>();
  /** Files of which a search has shown lines. */
  private readonly found = new Map<string, string>();
  private readonly failedEdits = new Map<string, number>();
  /** Files that are formatted after each change, see format.ts. */
  readonly formatted = new Set<string>();

  /** After the model has read or written a file. */
  saw(path: string, content: string | Uint8Array): void {
    this.versions.set(path, versionOf(content));
  }

  /** After a search has shown lines of this version. */
  sawLines(path: string, version: string): void {
    this.found.set(path, version);
  }

  /** After an edit. It shows no more of the file than was known before. */
  edited(path: string, before: string, after: string): void {
    if (this.versions.get(path) === versionOf(before)) this.saw(path, after);
    else this.sawLines(path, versionOf(after));
    this.failedEdits.delete(path);
  }

  /** Text that the user added to a message, if it is all of the file. */
  async sawAttached(attachments: Attachment[]): Promise<void> {
    for (const attachment of attachments) {
      if (!attachment.path || !("text" in attachment)) continue;
      try {
        const path = await realpath(resolve(attachment.path));
        const content = await Bun.file(path).bytes();
        if (new TextDecoder().decode(content) === attachment.text)
          this.saw(path, content);
      } catch {
        // Not readable any more. Then the model has to read it itself.
      }
    }
  }

  /**
   * Throws if the model does not know this content. `name` is what it calls the
   * file. Lines from a search are enough to replace them, but not to write the
   * whole file again.
   */
  check(
    path: string,
    content: Uint8Array,
    name: string,
    use: "edit" | "rewrite",
  ): void {
    const current = versionOf(content);
    const read = this.versions.get(path);
    const found = use === "edit" ? this.found.get(path) : undefined;
    if (read === current || found === current) return;
    throw new Error(
      read === undefined && found === undefined
        ? `Not changed: you have not read ${name} yet. Read it first, then change it.`
        : `Not changed: ${name} is not the same any more as when you last read it. Read it again, then change it.`,
    );
  }

  /** Returns how many edits of this file have failed in a row. */
  editFailed(path: string): number {
    const count = (this.failedEdits.get(path) ?? 0) + 1;
    this.failedEdits.set(path, count);
    return count;
  }

  editWorked(path: string): void {
    this.failedEdits.delete(path);
  }
}
