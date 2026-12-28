/** Text that is being typed. `cursor` is an index in `text`. */
export type Draft = { text: string; cursor: number };

export const emptyDraft: Draft = { text: "", cursor: 0 };
export const draftOf = (text: string): Draft => ({ text, cursor: text.length });

/** Stands for something that was pasted, so it is removed as a whole. */
const PASTE_LABEL =
  /\[(?:Pasted text #\d+, \d+ lines?|(?:Image|PDF|File) #\d+(?:: [^[\]\n]*)?)\]$/;
const segmenter = new Intl.Segmenter();

/** What the user sees as one character may be several in a string. */
const characters = (text: string): string[] =>
  Array.from(segmenter.segment(text), ({ segment }) => segment);

const before = ({ text, cursor }: Draft): string => text.slice(0, cursor);
const after = ({ text, cursor }: Draft): string => text.slice(cursor);

export const insert = (draft: Draft, added: string): Draft => ({
  text: before(draft) + added + after(draft),
  cursor: draft.cursor + added.length,
});

export type Movement =
  "left" | "right" | "wordLeft" | "wordRight" | "lineStart" | "lineEnd";

function target(draft: Draft, movement: Movement): number {
  const { cursor } = draft;
  switch (movement) {
    case "left":
      return cursor - (characters(before(draft)).at(-1)?.length ?? 0);
    case "right":
      return cursor + (characters(after(draft)).at(0)?.length ?? 0);
    case "wordLeft": {
      // Not a pattern with $: that tries again from every letter of a long word.
      let start = cursor;
      while (start > 0 && /\s/.test(draft.text[start - 1])) start--;
      while (start > 0 && /\S/.test(draft.text[start - 1])) start--;
      return start;
    }
    case "wordRight":
      return cursor + /^\s*\S*/.exec(after(draft))![0].length;
    case "lineStart":
      return before(draft).lastIndexOf("\n") + 1;
    case "lineEnd":
      return cursor + /^[^\n]*/.exec(after(draft))![0].length;
  }
}

export const move = (draft: Draft, movement: Movement): Draft => ({
  ...draft,
  cursor: target(draft, movement),
});

/** Removes what is between the cursor and where a movement would put it. */
export function remove(draft: Draft, movement: Movement): Draft {
  const label = movement === "left" && PASTE_LABEL.exec(before(draft));
  const to = label ? label.index : target(draft, movement);
  const start = Math.min(draft.cursor, to);
  const end = Math.max(draft.cursor, to);
  return {
    text: draft.text.slice(0, start) + draft.text.slice(end),
    cursor: start,
  };
}

/** The rows that the text takes up on the screen, as ranges of it. */
export function rowsOf(
  text: string,
  width: number,
): { start: number; end: number }[] {
  const rows = [{ start: 0, end: 0 }];
  let column = 0;
  let index = 0;
  for (const character of characters(text)) {
    const isBreak = character === "\n";
    const size = isBreak ? 0 : Bun.stringWidth(character);
    if (isBreak || column + size > width) {
      rows.push({ start: index + (isBreak ? 1 : 0), end: index });
      column = 0;
    }
    index += character.length;
    column += size;
    rows[rows.length - 1].end = index;
  }
  return rows;
}

export const cursorRow = (
  rows: { start: number }[],
  { cursor }: Draft,
): number => rows.findLastIndex(({ start }) => start <= cursor);

/** Moves to the row above (-1) or below (1), or returns undefined at the edge. */
export function moveRow(
  draft: Draft,
  direction: -1 | 1,
  width: number,
): Draft | undefined {
  const rows = rowsOf(draft.text, width);
  const row = cursorRow(rows, draft);
  const next = rows[row + direction];
  if (!next) return undefined;
  const column = Bun.stringWidth(
    draft.text.slice(rows[row].start, draft.cursor),
  );
  let cursor = next.start;
  for (const character of characters(draft.text.slice(next.start, next.end))) {
    const passed = draft.text.slice(next.start, cursor + character.length);
    if (Bun.stringWidth(passed) > column) break;
    cursor += character.length;
  }
  return { ...draft, cursor };
}
