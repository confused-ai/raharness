const TAG = "remembered";
const ANY_TAG = new RegExp(`<(\\s*/?\\s*)${TAG}\\b`, "gi");
/** At the end of a message, where it leaves the cache of earlier ones alone. */
const NOTE = new RegExp(`\\n\\n<${TAG}>\\n(?:[^\\n]+\\n)+</${TAG}>$`);

const part = (title: string, lines: string[]): string[] =>
  lines.length > 0 ? [title, ...lines] : [];

/**
 * Adds the saved facts that fit a message and are not in the system prompt, and
 * the rules that it is about, which are easily lost among all the others there.
 */
export function withMemoryNote(
  text: string,
  facts: string[],
  rules: string[] = [],
): string {
  if (facts.length + rules.length === 0) return text;
  const list = [
    ...part(
      "Older facts that the user asked you to remember, and that may matter here:",
      facts,
    ),
    ...part("Mistakes that you made before. Do not repeat them here:", rules),
  ]
    .join("\n")
    .replace(ANY_TAG, "<$1quoted");
  return `${text}\n\n<${TAG}>\n${list}\n</${TAG}>`;
}

/** What the user wrote, without the facts. */
export const withoutMemoryNote = (text: string): string =>
  text.replace(NOTE, "");
