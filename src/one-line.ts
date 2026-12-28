/** A text as one line, cut if it is longer than this. */
export function oneLine(text: string, maxChars: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > maxChars
    ? `${line.slice(0, maxChars - 1).toWellFormed()}…`
    : line;
}
