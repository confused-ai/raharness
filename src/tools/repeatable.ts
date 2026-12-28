import { isAbsolute } from "node:path";
import { isWithin } from "../paths";

/** Their result differs from run to run, or they act on more than files. */
const NEVER_THE_SAME =
  /\b(?:date|time|times|sleep|now|today|yesterday|ago|since|until|relative|uptime|watch|ps|top|htop|pgrep|pkill|kill|killall|lsof|netstat|random\w*|srandom|seconds|epoch\w*|uuidgen|uuid|shuf|jot|rand|who|w|last|df|vm_stat|iostat|osascript|open|say)\b/i;
/** Parts of a command that can be a path. */
const WORDS = /[^\s"'`;|&<>()=:,]+/g;
const SYSTEM_PATH =
  /^\/(?:dev\/(?:null|stdout|stderr)|(?:usr\/)?s?bin\/[^/]+)$/;

function looksOutside(word: string, workspace: string): boolean {
  if (word.startsWith("~") || word.split("/").includes("..")) return true;
  return (
    isAbsolute(word) && !SYSTEM_PATH.test(word) && !isWithin(workspace, word)
  );
}

/**
 * Whether a command gives the same result while no file of the project changes,
 * as far as its text shows. A script can still do anything, so results are only
 * used again for a short time, and always with a note.
 */
export const isRepeatable = (
  command: string,
  workspace = process.cwd(),
): boolean =>
  !NEVER_THE_SAME.test(command) &&
  !(command.match(WORDS) ?? []).some((word) => looksOutside(word, workspace));

/** The same for commands that differ only in spaces, where these have no meaning. */
export const sameCommand = (command: string): string =>
  /["'\\\n]/.test(command)
    ? command.trim()
    : command.trim().replace(/\s+/g, " ");
