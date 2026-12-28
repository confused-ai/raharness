/** What a model wants to replace in a file. */
export type TextEdit = {
  oldText: string;
  newText: string;
  replaceAll?: boolean;
};

export type EditedText = {
  text: string;
  count: number;
  /** What was different between the file and `oldText`, if anything was. */
  ignored?: string;
};

/** Places that an error lists. */
const MAX_PLACES = 10;
/** Lines of the file that an error shows in place of a text that is not in it. */
const MAX_CLOSEST_LINES = 20;
/** Share of the words of a line that another must have to count as similar. */
const MIN_SIMILARITY = 0.5;
/** Pairs of the same line that are compared to find the closest place. */
const MAX_VOTES = 1_000_000;

/** Length of a text that is looked for without its spaces. */
const MAX_SPACED_CHARS = 1_000;

type Line = {
  start: number;
  /** Before the line ending. */
  end: number;
  /** After the line ending. */
  next: number;
  text: string;
};

type Region = { start: number; end: number; newText: string };

function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  for (let start = 0; start < text.length;) {
    const newline = text.indexOf("\n", start);
    const next = newline < 0 ? text.length : newline + 1;
    let end = newline < 0 ? next : newline;
    if (newline > start && text[newline - 1] === "\r") end--;
    lines.push({ start, end, next, text: text.slice(start, end) });
    start = next;
  }
  return lines;
}

function lineNumberAt(text: string, position: number): number {
  let number = 1;
  for (
    let newline = text.indexOf("\n");
    newline >= 0 && newline < position;
    newline = text.indexOf("\n", newline + 1)
  )
    number++;
  return number;
}

/** Whether every line ends with \r\n, as in many files from Windows. */
const usesCrlf = (text: string): boolean =>
  text.includes("\r\n") && !/(^|[^\r])\n/.test(text);

/** Gives a text the line endings of the file that it is for. */
function withEndingsOf(file: string, text: string): string {
  const plain = text.replaceAll("\r\n", "\n");
  if (usesCrlf(file)) return plain.replaceAll("\n", "\r\n");
  return file.includes("\r\n") ? text : plain;
}

function positionsOf(text: string, part: string): number[] {
  const positions: number[] = [];
  for (
    let position = text.indexOf(part);
    position >= 0;
    position = text.indexOf(part, position + part.length)
  )
    positions.push(position);
  return positions;
}

/** Names the first places only: a text can be in a file thousands of times. */
function listLines<T>(places: T[], numberOf: (place: T) => number): string {
  const shown = places.slice(0, MAX_PLACES).map(numberOf).join(", ");
  const more = places.length - MAX_PLACES;
  return `lines ${shown}${more > 0 ? ` and ${more} more` : ""}`;
}

function replaceRegions(text: string, regions: Region[]): string {
  const parts: string[] = [];
  let position = 0;
  for (const { start, end, newText } of regions) {
    parts.push(text.slice(position, start), newText);
    position = end;
  }
  return parts.join("") + text.slice(position);
}

const isBlank = (line: string): boolean => line.trim() === "";

/** The white space that all lines start with. Blank lines do not count. */
function commonIndent(lines: string[]): string {
  let common: string | undefined;
  for (const line of lines) {
    if (isBlank(line)) continue;
    const indent = /^[ \t]*/.exec(line)![0];
    common ??= indent;
    while (!indent.startsWith(common)) common = common.slice(0, -1);
  }
  return common ?? "";
}

/** Moves lines from one indentation to another, if all of them have the first. */
function reindent(text: string, from: string, to: string): string | undefined {
  const lines = text.split("\n");
  if (!lines.every((line) => isBlank(line) || line.startsWith(from)))
    return undefined;
  return lines
    .map((line) => (isBlank(line) ? line : to + line.slice(from.length)))
    .join("\n");
}

/** Moves only the first line, if it has the indentation `from`. */
function reindentFirst(
  text: string,
  from: string,
  to: string,
): string | undefined {
  return text.startsWith(from) && !isBlank(text.split("\n", 1)[0])
    ? to + text.slice(from.length)
    : undefined;
}

/** Finds the lines of a file that are the same as others, by some comparison. */
function* sameLines(
  file: Line[],
  wanted: string[],
  isSame: (found: string[]) => boolean,
): Generator<number> {
  // Every line has to be there, so only the places of the rarest one count.
  const places = new Map<string, number[]>();
  for (const line of wanted) if (!isBlank(line)) places.set(line.trim(), []);
  if (places.size === 0) return;
  file.forEach(({ text }, index) => places.get(text.trim())?.push(index));
  const [rarest, candidates] = [...places].reduce((a, b) =>
    b[1].length < a[1].length ? b : a,
  );
  const offset = wanted.findIndex((line) => line.trim() === rarest);
  for (const place of candidates) {
    const index = place - offset;
    if (index < 0 || index + wanted.length > file.length) continue;
    const found = file.slice(index, index + wanted.length);
    if (isSame(found.map(({ text }) => text))) yield index;
  }
}

const sameWithoutTrailing = (wanted: string[]) => (found: string[]) =>
  wanted.every((line, index) => line.trimEnd() === found[index].trimEnd());

function sameWithoutIndent(wanted: string[]) {
  const indent = commonIndent(wanted).length;
  const plain = wanted.map((line) => line.slice(indent).trimEnd());
  return (found: string[]): boolean => {
    const foundIndent = commonIndent(found).length;
    return plain.every(
      (line, index) => line === found[index].slice(foundIndent).trimEnd(),
    );
  };
}

/** Models often put the first line where they think it is in the file. */
const sameButFirstIndent = (wanted: string[]) => (found: string[]) =>
  wanted.every((line, index) =>
    index === 0
      ? line.trim() === found[index].trim()
      : line.trimEnd() === found[index].trimEnd(),
  );

/** Compares whole lines and ignores white space that a model often gets wrong. */
function findLines(text: string, edit: TextEdit): EditedText | undefined {
  const lines = linesOf(text);
  const wanted = linesOf(edit.oldText).map((line) => line.text);
  const endsLine = edit.oldText.endsWith("\n");
  const plain = edit.newText.replaceAll("\r\n", "\n");
  /** `fit` gives the new lines the white space of those that were found. */
  const ways = [
    {
      ignored: "spaces at the end of lines",
      isSame: sameWithoutTrailing,
      fit: () => edit.newText,
    },
    {
      ignored: "the indentation",
      isSame: sameWithoutIndent,
      fit: (found: string[]) =>
        reindent(plain, commonIndent(wanted), commonIndent(found)),
    },
    {
      ignored: "the indentation of the first line",
      isSame: sameButFirstIndent,
      fit: (found: string[]) =>
        reindentFirst(
          plain,
          commonIndent(wanted.slice(0, 1)),
          commonIndent(found.slice(0, 1)),
        ),
    },
  ];
  for (const { ignored, isSame, fit } of ways) {
    const found = [...sameLines(lines, wanted, isSame(wanted))];
    if (found.length === 0) continue;
    if (found.length > 1)
      throw new Error(
        `old_text is not in the file exactly like this. Without ${ignored} it is there ${found.length} times (${listLines(found, (index) => index + 1)}). Copy the text exactly, with more of the text around it.`,
      );
    const matched = lines.slice(found[0], found[0] + wanted.length);
    const last = matched.at(-1)!;
    const newText = fit(matched.map((line) => line.text));
    // Where the new lines belong would be a guess.
    if (newText === undefined) return undefined;
    const region = {
      start: matched[0].start,
      end: endsLine ? last.next : last.end,
      newText: withEndingsOf(text, newText),
    };
    return { text: replaceRegions(text, [region]), count: 1, ignored };
  }
  return undefined;
}

type Token = { text: string; start: number; end: number; isWord: boolean };

/** The words and signs of a line, without the white space between them. */
const tokensOf = (line: string): Token[] =>
  [...line.matchAll(/([\p{L}\p{N}_]+)|[^\s\p{L}\p{N}_]/gu)].map((match) => ({
    text: match[0],
    start: match.index,
    end: match.index + match[0].length,
    isWord: match[1] !== undefined,
  }));

/** A pattern for tokens with any space between them, but some between words. */
const spaced = (tokens: Token[]): string =>
  tokens
    .map(({ text, isWord }, index) => {
      const sign = text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
      return index === 0 ? sign : gap(tokens[index - 1], { isWord }) + sign;
    })
    .join("");

const gap = (
  before: Pick<Token, "isWord"> | undefined,
  after: Pick<Token, "isWord"> | undefined,
): string =>
  before && after
    ? before.isWord && after.isWord
      ? "[ \\t]+"
      : "[ \\t]*"
    : "";

/**
 * Finds a part of one line that only has other spaces between its words and signs,
 * such as `"a":1` for `"a": 1`. Only what differs between the old and the new text
 * is replaced, so the rest keeps the spaces of the file.
 */
function findInLine(text: string, edit: TextEdit): EditedText | undefined {
  const { oldText, newText } = edit;
  if (oldText.length > MAX_SPACED_CHARS || /[\r\n]/.test(oldText + newText))
    return undefined;
  const from = tokensOf(oldText);
  const to = tokensOf(newText);
  const shorter = Math.min(from.length, to.length);
  let head = 0;
  while (head < shorter && from[head].text === to[head].text) head++;
  // Then the spaces themselves are what should change.
  if (head === from.length && head === to.length) return undefined;
  let tail = 0;
  while (
    tail < shorter - head &&
    from[from.length - 1 - tail].text === to[to.length - 1 - tail].text
  )
    tail++;
  if (from.length === 0) return undefined;

  /** The tokens that go, and those that come in their place. */
  const old = from.slice(head, from.length - tail);
  const added = to.slice(head, to.length - tail);
  const after = from.slice(from.length - tail);
  // A part of a longer word or number is something else.
  const pattern = new RegExp(
    [
      from[0].isWord ? "(?<![\\p{L}\\p{N}_])" : "",
      `(${spaced(from.slice(0, head))})`,
      `(${gap(from[head - 1], from[head])})`,
      `(${spaced(old)})`,
      old.length > 0 ? gap(old.at(-1), after[0]) : "",
      spaced(after),
      from.at(-1)!.isWord ? "(?![\\p{L}\\p{N}_])" : "",
    ].join(""),
    "gu",
  );
  const [found, another] = text.matchAll(pattern);
  if (!found || another) return undefined;
  const [, kept, space, removed] = found;
  const start = found.index + kept.length;
  let replacement = "";
  if (old.length > 0) {
    // Without anything new, the space before it goes too.
    if (added.length > 0)
      replacement = space + newText.slice(added[0].start, added.at(-1)!.end);
  } else {
    // Something is put in between, with the spaces that the model gave it.
    const between = newText.slice(
      to[head - 1]?.end ?? 0,
      to[to.length - tail]?.start ?? newText.length,
    );
    replacement = space ? between.trimEnd() : between;
  }
  return {
    text: replaceRegions(text, [
      {
        start,
        end: start + (old.length > 0 ? space.length + removed.length : 0),
        newText: replacement,
      },
    ]),
    count: 1,
    ignored: "the spaces inside the line",
  };
}

const wordsOf = (line: string): Set<string> =>
  new Set(line.match(/[\p{L}\p{N}_]+/gu) ?? []);

/** Where the lines of `wanted` are most likely, or undefined if nowhere. */
function closestStart(file: Line[], wanted: string[]): number | undefined {
  // Each line that is in both votes for the place where the text would start.
  const offsets = new Map<string, number[]>();
  wanted.forEach((line, index) => {
    // A lone bracket is everywhere.
    if (!/[\p{L}\p{N}]/u.test(line)) return;
    const key = line.trim();
    const same = offsets.get(key);
    if (same) same.push(index);
    else offsets.set(key, [index]);
  });
  // The rarest lines say most, so those that are everywhere are left out first.
  const pairs = new Map<string, number>();
  for (const { text } of file) {
    const key = text.trim();
    const same = offsets.get(key);
    if (same) pairs.set(key, (pairs.get(key) ?? 0) + same.length);
  }
  let sum = 0;
  for (const [key, count] of [...pairs].sort(([, a], [, b]) => a - b))
    if ((sum += count) > MAX_VOTES) offsets.delete(key);
  const votes = new Map<number, number>();
  file.forEach(({ text }, index) => {
    for (const offset of offsets.get(text.trim()) ?? [])
      votes.set(index - offset, (votes.get(index - offset) ?? 0) + 1);
  });
  let best: number | undefined;
  for (const [start, count] of votes)
    if (count > (votes.get(best ?? NaN) ?? 0)) best = start;
  if (best !== undefined) return Math.max(0, best);

  // Not one line is the same, so look for one that has most of the same words.
  const longest = wanted.reduce((a, b) =>
    b.trim().length > a.trim().length ? b : a,
  );
  const words = wordsOf(longest);
  if (words.size === 0) return undefined;
  let highest = MIN_SIMILARITY;
  file.forEach(({ text }, index) => {
    const others = wordsOf(text);
    const shared = [...words].filter((word) => others.has(word)).length;
    const similarity = shared / Math.max(words.size, others.size);
    if (similarity <= highest) return;
    highest = similarity;
    best = Math.max(0, index - wanted.indexOf(longest));
  });
  return best;
}

/** Shows what the file has instead, so that the next try can be right. */
function describeClosest(text: string, oldText: string): string {
  const lines = linesOf(text);
  const wanted = linesOf(oldText).map((line) => line.text);
  const start = closestStart(lines, wanted);
  if (start === undefined)
    return "old_text was not found, and no line of the file is like it. Read the file again and copy the text exactly.";
  const count = Math.min(wanted.length, MAX_CLOSEST_LINES);
  const shown = lines.slice(start, start + count);
  return `old_text was not found. Copy the text exactly, with its white space. The closest is on ${shown.length === 1 ? `line ${start + 1}` : `lines ${start + 1} to ${start + shown.length}`}:\n${shown.map((line) => line.text).join("\n")}`;
}

function findEdit(text: string, edit: TextEdit): EditedText {
  const { oldText, newText, replaceAll } = edit;
  for (const wanted of new Set([oldText, withEndingsOf(text, oldText)])) {
    const positions = positionsOf(text, wanted);
    if (positions.length === 0) continue;
    if (positions.length > 1 && !replaceAll)
      throw new Error(
        `old_text occurs ${positions.length} times (${listLines(positions, (position) => lineNumberAt(text, position))}). Include more surrounding text, or set replace_all.`,
      );
    const fitted = withEndingsOf(text, newText);
    return {
      text: replaceRegions(
        text,
        positions.map((start) => ({
          start,
          end: start + wanted.length,
          newText: fitted,
        })),
      ),
      count: positions.length,
      ...(wanted !== oldText && { ignored: "the line endings" }),
    };
  }
  const edited = findLines(text, edit) ?? findInLine(text, edit);
  if (!edited) throw new Error(describeClosest(text, oldText));
  return edited;
}

/**
 * Replaces a text that must be in the file once. If it is not there exactly, only
 * differences in white space are ignored, and only if one place is left then:
 * nothing is ever guessed. Throws an error that helps the model to correct itself.
 */
export function editText(text: string, edit: TextEdit): EditedText {
  if (edit.oldText === edit.newText)
    throw new Error("old_text and new_text are the same.");
  const edited = findEdit(text, edit);
  if (edited.text === text)
    throw new Error(
      "This edit would not change the file: it already has new_text there.",
    );
  return edited;
}
