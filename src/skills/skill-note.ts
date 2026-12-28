import { oneLine } from "../one-line";
import { hideSecrets } from "../secrets";
import type { Message } from "../types";
import type { Skill } from "./load";

/** About 5,000 tokens. What is longer belongs in other files of the skill. */
export const MAX_INSTRUCTIONS_CHARS = 20_000;
const MAX_LISTED_FILES = 40;
/** Some skills name their folder like this. */
const SKILL_FOLDER = "${CLAUDE_SKILL_DIR}";

/** The tool with which agents load a skill. */
export const USE_SKILL = "use_skill";

const TAG = "skill";
const ANY_TAG = new RegExp(`<(\\s*/?\\s*)${TAG}\\b`, "gi");
/** At the end of a message, where it leaves the cache of earlier ones alone. */
const NOTE = new RegExp(`\\n\\n<${TAG} name="[^"\\n]*">\\n[^]*\\n</${TAG}>$`);

const LAST_SKILL = new RegExp(
  `(?:^|\\n\\n)<${TAG} name="([^"\\n]*)">\\n[^]*\\n</${TAG}>`,
);

const HINT_TAG = "matching-skills";
const ANY_HINT_TAG = new RegExp(`<(\\s*/?\\s*)${HINT_TAG}\\b`, "gi");
const HINT = new RegExp(`\\n\\n<${HINT_TAG}>\\n(?:[^\\n]+\\n)+</${HINT_TAG}>$`);
const MAX_HINT_CHARS = 160;

/** What an agent gets to read when it uses a skill. */
export function skillText(
  skill: Skill,
  maxChars = MAX_INSTRUCTIONS_CHARS,
): string {
  const { name, instructions, files, folder } = skill;
  const text = hideSecrets(
    instructions.replaceAll(SKILL_FOLDER, folder),
  ).replace(ANY_TAG, "<$1quoted-skill");
  const shown =
    text.length > maxChars
      ? `${text.slice(0, maxChars).toWellFormed()}\n[truncated: the instructions are too long]`
      : text;
  const paths = [...files.keys()];
  const more = paths.length - MAX_LISTED_FILES;
  const list =
    paths.length > 0
      ? `\n\nOther files of this skill: ${paths.slice(0, MAX_LISTED_FILES).join(", ")}${more > 0 ? ` and ${more} more` : ""}\nRead them with use_skill and \`file\`. Commands can run its scripts by their full path in ${folder}, which they cannot change. They have no internet.`
      : "";
  return `<${TAG} name="${name}">\n${shown}${list}\n</${TAG}>`;
}

/** Adds the instructions of the skill that the user started. */
export const withSkillNote = (
  text: string,
  skill: Skill | undefined,
): string => (skill ? `${text}\n\n${skillText(skill)}` : text);

/**
 * Names the skills that seem to fit a message, so that the agent picks one by
 * itself. It decides: loading the wrong one would cost far more than this.
 */
export function withSkillHint(text: string, matching: Skill[]): string {
  if (matching.length === 0) return text;
  const list = matching
    .map(
      ({ name, description }) =>
        `- ${name}: ${oneLine(description, MAX_HINT_CHARS)}`,
    )
    .join("\n")
    .replace(ANY_HINT_TAG, "<$1quoted");
  return `${text}\n\n<${HINT_TAG}>\nIf one of these skills fits the task, load it with ${USE_SKILL} before you begin. If none does, ignore this.\n${list}\n</${HINT_TAG}>`;
}

/** The names of all skills whose instructions the agent can still read. */
export function skillsIn(messages: Message[]): Set<string> {
  const texts = messages.flatMap(({ content }) =>
    typeof content === "string"
      ? [content]
      : content.flatMap((block) =>
          block.type === "tool_result" ? [block.content] : [],
        ),
  );
  return new Set(texts.flatMap((text) => skillIn(text) ?? []));
}

/** The name of the skill whose instructions a text ends with. */
export const skillIn = (text: string): string | undefined =>
  LAST_SKILL.exec(text)?.[1];

/** What the user wrote, without the instructions. */
export const withoutSkillNote = (text: string): string =>
  text.replace(HINT, "").replace(NOTE, "");
