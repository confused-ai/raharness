import { errorMessage } from "../errors";
import { logEvent } from "../logger";
import { askGit } from "./program";

/** Git commands that write a name and an address into what they make. */
const SIGNS =
  /\bgit\b[^\n]*\b(?:commit|merge|rebase|cherry-pick|revert|am|tag|stash|pull|notes)\b/;
/** The command says itself who it is. */
const HAS_OWN = /\buser\.(?:name|email)\b|\bGIT_(?:AUTHOR|COMMITTER)_/;

/**
 * Who the user is for git, as variables for a command in the sandbox. The
 * user's settings are hidden there, so git would make up a name and an address.
 */
export async function gitIdentity(
  command: string,
): Promise<Record<string, string>> {
  if (!SIGNS.test(command) || HAS_OWN.test(command)) return {};
  try {
    const [name, email] = await Promise.all(
      ["user.name", "user.email"].map((key) =>
        askGit(["config", "--get", key]),
      ),
    );
    return {
      ...(name && { GIT_AUTHOR_NAME: name, GIT_COMMITTER_NAME: name }),
      ...(email && { GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_EMAIL: email }),
    };
  } catch (error) {
    // The command can still run, and git says what is missing.
    logEvent("warn", "git.identity_failed", "harness", {
      error: errorMessage(error),
    });
    return {};
  }
}
