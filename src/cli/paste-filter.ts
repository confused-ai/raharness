// Terminals put these around pasted text when asked to ("bracketed paste").
const PASTE_START = "\u001b[200~";
const PASTE_END = "\u001b[201~";
const MAX_INLINE_PASTE_CHARS = 500;

/** How much of the end of `text` could be the start of `marker`, cut off by a read. */
function partialMarkerLength(text: string, marker: string): number {
  // Outside a paste, a shorter match is probably the Escape key or an arrow key.
  const shortest = marker === PASTE_START ? 3 : 1;
  for (let length = marker.length - 1; length >= shortest; length--)
    if (text.endsWith(marker.slice(0, length))) return length;
  return 0;
}

/**
 * Stops the line breaks in pasted text from acting as the Enter key: long or
 * multi-line pastes are shown as a short label, which `expand` turns back into
 * the pasted text.
 */
export class PasteFilter {
  private held = "";
  private paste: string | undefined;
  private readonly pastes = new Map<string, string>();

  /** Takes raw terminal input and returns what the line editor should receive. */
  push(input: string): string {
    let rest = this.held + input;
    this.held = "";
    let output = "";
    while (rest) {
      const marker = this.paste === undefined ? PASTE_START : PASTE_END;
      const markerAt = rest.indexOf(marker);
      const end =
        markerAt >= 0
          ? markerAt
          : rest.length - partialMarkerLength(rest, marker);
      const text = rest.slice(0, end);
      if (markerAt < 0) this.held = rest.slice(end);
      rest = markerAt < 0 ? "" : rest.slice(markerAt + marker.length);

      if (this.paste === undefined) {
        output += this.typed(text);
        if (markerAt >= 0) this.paste = "";
      } else {
        this.paste += text;
        if (markerAt >= 0) {
          output += this.label(this.paste);
          this.paste = undefined;
        }
      }
    }
    return output;
  }

  expand(line: string): string {
    return line.replace(
      /\[Pasted text #\d+, \d+ lines?\]/g,
      (label) => this.pastes.get(label) ?? label,
    );
  }

  /** Several lines in one read are a paste from a terminal that sends no markers. */
  private typed(text: string): string {
    const body = text.replace(/(?<![\r\n])[\r\n]+$/, "");
    if (!/[\r\n]/.test(body)) return text;
    return this.label(body) + (body.length < text.length ? "\r" : "");
  }

  /** What to show for a pasted text: itself if it is short, or a label. */
  label(paste: string): string {
    const text = paste
      .replace(/\r\n?/g, "\n")
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
      .replace(/(?<!\n)\n+$/, "");
    if (!text.includes("\n") && text.length <= MAX_INLINE_PASTE_CHARS)
      return text;
    const lines = text.split("\n").length;
    const label = `[Pasted text #${this.pastes.size + 1}, ${lines} line${lines === 1 ? "" : "s"}]`;
    this.pastes.set(label, text);
    return label;
  }
}
