import { structuredPatch } from "diff";

/** The model knows what it wrote; this only shows where it went. */
const MAX_LINES = 24;
const MAX_LINE_CHARS = 200;
const DIFF_TIMEOUT_MS = 300;

/** The lines that a change removed and added, with their numbers, cut if many. */
export function changedLines(before: string, after: string): string {
  const patch = structuredPatch("", "", before, after, "", "", {
    context: 0,
    timeout: DIFF_TIMEOUT_MS,
  });
  if (!patch) return "Too many lines changed to list them.";
  const lines = patch.hunks.flatMap((hunk) => {
    let { oldStart, newStart } = hunk;
    return hunk.lines
      .filter((line) => !line.startsWith("\\"))
      .map((line) => {
        const number = line.startsWith("-") ? oldStart++ : newStart++;
        const text = line.slice(1).trimEnd();
        const shown =
          text.length > MAX_LINE_CHARS
            ? `${text.slice(0, MAX_LINE_CHARS)}…`
            : text;
        return `${line[0]}${number}: ${shown}`;
      });
  });
  if (lines.length <= MAX_LINES) return lines.join("\n");
  const half = MAX_LINES / 2;
  return [
    ...lines.slice(0, half),
    `[${lines.length - MAX_LINES} more changed lines]`,
    ...lines.slice(-half),
  ].join("\n");
}
