import { hideSecrets } from "../secrets";

export const MAX_TOOL_OUTPUT_CHARS = 12_000;

const TRUNCATED = "\n[truncated: the rest is not shown]";

/** Removes half an emoji, or another cut character, from the end of a text. */
export function dropCutCharacter(text: string): string {
  return text.replace(/[\uD800-\uDBFF]$/, "");
}

/** The end of a cut text gets the rest: errors and totals are usually there. */
const HEAD_SHARE = 1 / 4;

/** The first characters, up to the end of a line unless that wastes too much. */
function firstPart(text: string, maxChars: number): string {
  const part = text.slice(0, maxChars);
  const lineEnd = part.lastIndexOf("\n") + 1;
  return lineEnd > maxChars / 2
    ? part.slice(0, lineEnd)
    : dropCutCharacter(part);
}

/** The last characters, from the start of a line unless that wastes too much. */
function lastPart(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  const part = text.slice(-maxChars);
  const lineStart = part.indexOf("\n") + 1;
  return lineStart > 0 && lineStart < maxChars / 2
    ? part.slice(lineStart)
    : part.replace(/^[\uDC00-\uDFFF]/, "");
}

/** The start and the end of a long text. `end` is given if `text` lacks it. */
export function bothEnds(
  text: string,
  maxChars: number,
  end = text,
): { first: string; last: string } {
  const first = firstPart(text, Math.floor(maxChars * HEAD_SHARE));
  return { first, last: lastPart(end, maxChars - first.length) };
}

/** Puts a note between the two ends of a cut text, on a line of its own. */
export const joinEnds = (first: string, note: string, last: string): string =>
  `${first}${first.endsWith("\n") ? "" : "\n"}[truncated: ${note}]\n${last}`;

/** Leaves out the middle of a text that is too long. */
export function cutMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const { first, last } = bothEnds(text, maxChars);
  const missing = text.length - first.length - last.length;
  return joinEnds(
    first,
    `${missing.toLocaleString("en")} characters are not shown here`,
    last,
  );
}

/** The start of a text. `truncated`: some of it is already missing. */
export function limitOutput(
  text: string,
  maxChars = MAX_TOOL_OUTPUT_CHARS,
  truncated = false,
): string {
  return truncated || text.length > maxChars
    ? dropCutCharacter(text.slice(0, maxChars)) + TRUNCATED
    : text;
}

/** Enough to recognize a secret that began long before the latest lines. */
const TAIL_CHARS = 16_000;

/** The end of an output that is still being written. */
export class OutputTail {
  private text = "";

  add(text: string): void {
    this.text += text;
    if (this.text.length <= TAIL_CHARS) return;
    const kept = this.text.slice(-TAIL_CHARS);
    // Half a line could be half a secret, which would not be recognized.
    this.text = kept.slice(kept.search(/[\r\n]|$/));
  }

  /** The last complete lines with any text, without secrets. */
  latest(count: number): string[] {
    const end = Math.max(
      this.text.lastIndexOf("\n"),
      this.text.lastIndexOf("\r"),
    );
    return hideSecrets(this.text.slice(0, end + 1))
      .split(/[\r\n]+/)
      .filter((line) => line.trim())
      .slice(-count);
  }
}
