const MAX_PRINTABLE_CHARS = 60;

/** One short line that is safe to print: no control or invisible characters. */
export function printable(
  text: string,
  maxChars = MAX_PRINTABLE_CHARS,
): string {
  const line = text.replace(/[\s\p{C}]+/gu, " ").trim();
  return line.length > maxChars
    ? `${line.slice(0, maxChars - 3).toWellFormed()}...`
    : line;
}

/** Text that others wrote, without characters that could control the terminal. */
export const withoutControls = (text: string): string =>
  text.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n\t]/gu, "");

/**
 * Shows characters that can hide or reorder text in a terminal as codes. For
 * text that the user must be able to judge before approving it.
 */
export const showHidden = (text: string): string =>
  text.replace(/[^\P{C}\n\t]|[\u2028\u2029]/gu, (character) => {
    const code = character.codePointAt(0)!.toString(16);
    return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, "0")}`;
  });
