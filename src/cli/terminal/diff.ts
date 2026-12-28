import { extname } from "node:path";
import { diffWordsWithSpace, structuredPatch } from "diff";
import { showHidden } from "../../printable";
import { editText } from "../../tools/text-edit";
import { resolveReadPath } from "../../tools/workspace-paths";
import { highlight } from "./highlight";
import { fill, hang, style, tabsAsSpaces, wrapExactly } from "./style";
import { theme, type Tints } from "./theme";

const MAX_BYTES = 500_000;
const CONTEXT_LINES = 3;
const DIFF_TIMEOUT_MS = 500;
/** Longer files are shown without colored code, longer lines without marked words. */
const MAX_COLORED_CHARS = 100_000;
const MAX_LINE_CHARS = 1_000;

type FileChange = { before: string | undefined; after: string };

/** The file as it is now, or undefined if it does not exist or is not text. */
async function currentText(path: string): Promise<string | undefined> {
  try {
    const file = Bun.file(await resolveReadPath(path));
    if (file.size > MAX_BYTES) return undefined;
    return new TextDecoder("utf-8", { fatal: true }).decode(await file.bytes());
  } catch {
    return undefined;
  }
}

/** What a call will change. For a document, `after` is the Markdown it is made from. */
export async function plannedChange(
  name: string,
  input: Record<string, unknown>,
): Promise<FileChange> {
  const before = await currentText(String(input.path));
  if (name !== "edit_file") return { before, after: String(input.content) };
  const edit = {
    oldText: String(input.old_text),
    newText: String(input.new_text),
    replaceAll: input.replace_all === true,
  };
  try {
    if (before !== undefined)
      return { before, after: editText(before, edit).text };
  } catch {
    // This edit fails, so there is only what the model wants to show.
  }
  return { before: edit.oldText, after: edit.newText };
}

type Line = {
  /** In the file as it was for removed lines, otherwise as it will be. */
  number?: number;
  sign: "+" | "-" | " " | "\\" | "…";
  text: string;
};

function changedLines({ before = "", after }: FileChange): Line[] {
  const patch = structuredPatch("", "", before, after, "", "", {
    context: CONTEXT_LINES,
    timeout: DIFF_TIMEOUT_MS,
  });
  const all = (text: string, sign: "+" | "-"): Line[] =>
    text.split("\n").map((line, index) => ({
      number: index + 1,
      sign,
      text: line,
    }));
  if (!patch) return [...all(before, "-"), ...all(after, "+")];
  return patch.hunks.flatMap(({ oldStart, newStart, lines }, index) => {
    let oldLine = oldStart;
    let newLine = newStart;
    const gap: Line[] = index > 0 ? [{ sign: "…", text: "" }] : [];
    return [
      ...gap,
      ...lines.map((line): Line => {
        const sign = line[0] as Line["sign"];
        const text = line.slice(1);
        if (sign === "\\") return { sign, text };
        if (sign === "-") return { number: oldLine++, sign, text };
        if (sign === " ") oldLine++;
        return { number: newLine++, sign, text };
      }),
    ];
  });
}

/** Columns of a line, from the first to before the last. */
type Range = [start: number, end: number];

/** The words that differ, or none if most of the line does. */
function changedWords(before: string, after: string): [Range[], Range[]] {
  const longest = Math.max(before.length, after.length);
  if (longest > MAX_LINE_CHARS) return [[], []];
  const ranges: [Range[], Range[]] = [[], []];
  let [oldColumn, newColumn, same] = [0, 0, 0];
  for (const { value, added, removed } of diffWordsWithSpace(before, after)) {
    const width = Bun.stringWidth(value);
    if (removed) ranges[0].push([oldColumn, oldColumn + width]);
    else if (added) ranges[1].push([newColumn, newColumn + width]);
    else same += value.trim().length;
    if (!added) oldColumn += width;
    if (!removed) newColumn += width;
  }
  return same * 3 >= longest ? ranges : [[], []];
}

/** Compares lines with the ones that replace them. */
function markChanges(lines: Line[]): Map<Line, Range[]> {
  const marks = new Map<Line, Range[]>();
  let at = 0;
  const run = (sign: string): Line[] => {
    const start = at;
    while (lines[at]?.sign === sign) at++;
    return lines.slice(start, at);
  };
  while (at < lines.length) {
    const removed = run("-");
    const added = run("+");
    if (removed.length === 0 && added.length === 0) at++;
    for (const [index, line] of removed.entries()) {
      const replacement = added[index];
      if (!replacement) break;
      const [before, after] = changedWords(line.text, replacement.text);
      marks.set(line, before).set(replacement, after);
    }
  }
  return marks;
}

function paint(
  text: string,
  ranges: Range[],
  color: (text: string) => string,
): string {
  let column = 0;
  let painted = "";
  for (const [start, end] of ranges) {
    painted += Bun.sliceAnsi(text, column, start);
    painted += color(Bun.sliceAnsi(text, start, end));
    column = end;
  }
  return painted + Bun.sliceAnsi(text, column);
}

/** Draws the lines on colored backgrounds, with the code itself colored too. */
function tintedLines(
  lines: Line[],
  { before = "", after }: FileChange,
  clean: (text: string) => string,
  language: string,
  numberWidth: number,
  width: number,
  tints: Tints,
): string[] {
  const code = (text: string): string[] =>
    text.length > MAX_COLORED_CHARS
      ? []
      : highlight(text.split("\n").map(clean).join("\n"), language).split("\n");
  const [oldCode, newCode] = [code(before), code(after)];
  const marks = markChanges(lines);
  return lines.flatMap((line) => {
    const { number, sign, text } = line;
    const [tint, wordTint, signColor] =
      sign === "+"
        ? [tints.added, tints.addedWord, style.good]
        : sign === "-"
          ? [tints.removed, tints.removedWord, style.bad]
          : [];
    const colored =
      number === undefined
        ? style.dim(text)
        : ((sign === "-" ? oldCode : newCode)[number - 1] ?? text);
    const marked = wordTint
      ? paint(colored, marks.get(line) ?? [], wordTint)
      : colored;
    const start = `${style.dim(String(number ?? "").padStart(numberWidth))} ${signColor?.(sign) ?? style.dim(sign)} `;
    return hang(start, wrapExactly(marked, width - numberWidth - 3))
      .split("\n")
      .map((row) => (tint ? tint(fill(row, width)) : row));
  });
}

/**
 * Every changed line, with a few around it. Characters that could hide
 * something are shown as codes, as the user decides by what they see here.
 */
export function formatChange(
  change: FileChange,
  width: number,
  path = "",
): string {
  if (change.before === change.after) return "(no changes)";
  const isNew = change.before === undefined;
  // Only shown where it differs: otherwise it would be on every line.
  const usesCr = [change.before ?? change.after, change.after].every((text) =>
    text.includes("\r\n"),
  );
  const clean = (text: string): string =>
    tabsAsSpaces(showHidden(usesCr ? text.replace(/\r$/, "") : text));
  const lines = changedLines(change)
    // A new file is shown in full, so nothing is said about how it ends.
    .filter(({ sign }) => !(isNew && sign === "\\"))
    .map((line) => ({ ...line, text: clean(line.text) }));
  const count = (sign: string) =>
    lines.filter((line) => line.sign === sign).length;
  const summary = isNew
    ? `${count("+")} ${count("+") === 1 ? "line" : "lines"}`
    : `${style.good(`+${count("+")}`)} ${style.bad(`-${count("-")}`)}`;
  const numberWidth = Math.max(
    ...lines.map(({ number }) => String(number ?? "").length),
  );
  if (theme.tints) {
    const language = extname(path).slice(1).toLowerCase();
    return [
      summary,
      ...tintedLines(
        lines,
        change,
        clean,
        language,
        numberWidth,
        width,
        theme.tints,
      ),
    ].join("\n");
  }
  const color = (sign: string, text: string): string =>
    sign === "+" ? style.good(text) : sign === "-" ? style.bad(text) : text;
  return [
    summary,
    ...lines.map(({ number, sign, text }) =>
      hang(
        `${style.dim(String(number ?? "").padStart(numberWidth))} ${color(sign, sign)} `,
        color(sign, wrapExactly(text, width - numberWidth - 3)),
      ),
    ),
  ].join("\n");
}
