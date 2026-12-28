import { constants } from "node:fs";
import { access, open, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { errorCode } from "../errors";

/** File names may have up to 255 bytes. */
const MAX_NAME_CHARS = 50;

/** The permissions of a file that may be changed, or undefined if there is none. */
async function currentMode(path: string): Promise<number | undefined> {
  try {
    const { mode } = await stat(path);
    // Replacing a file needs no right to write to it, but it should.
    await access(path, constants.W_OK);
    return mode & 0o7777;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Writes a file beside the old one and then swaps them, so that nobody ever sees
 * half of it, not even after a crash. Keeps the permissions; `newMode` is for a new file.
 */
export async function writeAtomically(
  path: string,
  content: string | Uint8Array,
  newMode?: number,
): Promise<void> {
  const mode = await currentMode(path);
  const draft = join(
    dirname(path),
    `.${basename(path).slice(0, MAX_NAME_CHARS)}.${crypto.randomUUID()}.tmp`,
  );
  try {
    const file = await open(draft, "wx", mode ?? newMode);
    try {
      await file.writeFile(content);
      // The mode above is limited by the user's umask.
      if (mode !== undefined) await file.chmod(mode);
    } finally {
      await file.close();
    }
    await rename(draft, path);
  } catch (error) {
    await rm(draft, { force: true });
    throw error;
  }
}
