import { realpath } from "node:fs/promises";
import { ABOUT_NOTES } from "./harness-note";
import { readInstructions } from "./instructions";

const MAX_PROJECT_NOTES_CHARS = 20_000;
/** A tenth of the window, at about four characters per token. */
const NOTES_CHARS_PER_TOKEN = 0.4;

type PromptOptions = {
  /** Facts and rules from earlier conversations, with what they are. */
  memory?: string;
  /** Default: the current folder. */
  workspace?: string;
  /** The model's window. Default: large enough for long notes. */
  contextTokens?: number;
};

/**
 * The system prompt for each turn. Reads AGENTS.md and CLAUDE.md from the working
 * directory, if present, so changed instructions apply without a restart. Has the date but
 * not the time: a change makes the provider's cache useless.
 */
export async function buildSystemPrompt(
  instructions: string,
  {
    memory,
    workspace = process.cwd(),
    contextTokens = Infinity,
  }: PromptOptions = {},
): Promise<string> {
  const root = await realpath(workspace).catch(() => undefined);
  const maxChars = Math.min(
    MAX_PROJECT_NOTES_CHARS,
    Math.floor(contextTokens * NOTES_CHARS_PER_TOKEN),
  );
  const found = root ? await readInstructions(root, root, maxChars) : [];
  const today = new Date().toLocaleDateString("en-CA");
  return [
    instructions,
    `Today's date: ${today}`,
    "In the user's messages, @ before a path, as in @src/main.ts, names that file.",
    ABOUT_NOTES,
    ...(memory ? [memory] : []),
    ...found.map(
      ({ file, text }) => `Instructions for this folder from ${file}:\n${text}`,
    ),
  ].join("\n\n");
}
