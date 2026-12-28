import { homedir } from "node:os";
import { isAbsolute, relative } from "node:path";
import { outlineOf } from "../tools/files";

const TAG = "folder-files";
const ANY_TAG = new RegExp(`<(\\s*/?\\s*)${TAG}\\b`, "gi");
const NOTE = new RegExp(`\\n\\n<${TAG}>\\n(?:[^\\n]+\\n)+</${TAG}>$`);
const MAX_CHARS = 3_000;

/** Looking through a home folder makes macOS ask the user about parts of it. */
function hasHome(folder: string): boolean {
  const home = relative(folder, homedir());
  return !home.startsWith("..") && !isAbsolute(home);
}

/**
 * What is in the folder, which saves the agent the steps of looking around. This
 * belongs at the end of the first message of a conversation: in the system
 * prompt, every new file would make the provider's cache useless.
 */
export async function folderNote(
  folder = process.cwd(),
): Promise<string | undefined> {
  if (hasHome(folder)) return undefined;
  const lines = await outlineOf(folder, MAX_CHARS);
  if (lines.length === 0) return undefined;
  const list = lines
    .map((line) => line.replace(/\p{Cc}/gu, "?"))
    .join("\n")
    .replace(ANY_TAG, "<$1quoted");
  return `<${TAG}>\nIn the current folder when this conversation started, without ignored files and those with secrets:\n${list}\n</${TAG}>`;
}

/** What the user wrote, without the list. */
export const withoutFolderNote = (text: string): string =>
  text.replace(NOTE, "");
