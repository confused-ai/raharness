import { background, describeCommand } from "./background";

const TAG = "background-commands";
const ANY_TAG = new RegExp(`<(\\s*/?\\s*)${TAG}\\b`, "gi");
/** At the end of a message, where it leaves the cache of earlier ones alone. */
const NOTE = new RegExp(`\\n\\n<${TAG}>\\n(?:[^\\n]+\\n)+</${TAG}>$`);

/** Reminds the agent of what it started, also after the history was shortened. */
export function withBackgroundNote(text: string): string {
  const commands = background.list();
  if (commands.length === 0) return text;
  const list = commands
    .map(describeCommand)
    .join("\n")
    .replace(ANY_TAG, "<$1quoted");
  return `${text}\n\n<${TAG}>\nCommands that you started in the background; check_command shows their output:\n${list}\n</${TAG}>`;
}

/** What the user wrote, without the list. */
export const withoutBackgroundNote = (text: string): string =>
  text.replace(NOTE, "");
