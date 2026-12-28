import chalk from "chalk";
import type { Token, Tokens } from "marked";
import { markdownTokens } from "../../markdown";
import { highlight } from "./highlight";
import { hang, style, wrapExactly, wrapWords } from "./style";

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};
const MIN_COLUMN_WIDTH = 6;

const decodeEntities = (text: string): string =>
  text.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (entity) => ENTITIES[entity]);

function inline(tokens: Token[] = []): string {
  return tokens.map(inlineToken).join("");
}

function inlineToken(token: Token): string {
  switch (token.type) {
    case "strong":
      return chalk.bold(inline(token.tokens));
    case "em":
      return chalk.italic(inline(token.tokens));
    case "del":
      return chalk.strikethrough(inline(token.tokens));
    case "codespan":
      return style.accent(token.text);
    case "br":
      return "\n";
    case "checkbox":
      return token.checked ? "☒ " : "☐ ";
    case "link":
    case "image": {
      const text = token.tokens?.length ? inline(token.tokens) : token.text;
      // The address is always shown: the text alone could mislead.
      return text === token.href || `mailto:${text}` === token.href
        ? chalk.underline(text)
        : `${chalk.underline(text)} ${style.dim(`(${token.href})`)}`;
    }
    default:
      return "tokens" in token && token.tokens
        ? inline(token.tokens)
        : decodeEntities("text" in token ? token.text : token.raw);
  }
}

function heading({ depth, tokens }: Tokens.Heading, width: number): string {
  const text = wrapWords(inline(tokens), width);
  return depth === 1 ? chalk.bold.underline(text) : chalk.bold(text);
}

function list({ items, ordered, start }: Tokens.List, width: number): string {
  const first = Number(start) || 1;
  const markerWidth = ordered ? `${first + items.length - 1}. `.length : 2;
  const loose = items.some((item) => item.loose);
  return items
    .map((item, index) => {
      // A task already starts with its checkbox.
      const marker = ordered ? `${first + index}. ` : item.task ? "" : "• ";
      return hang(
        marker && style.dim(marker.padStart(markerWidth)),
        blocks(item.tokens, width - markerWidth, loose ? "\n\n" : "\n"),
      );
    })
    .join(loose ? "\n\n" : "\n");
}

/** Makes the widest columns narrower until the table fits. */
function fitColumns(natural: number[], available: number): number[] {
  const widths = [...natural];
  let excess = widths.reduce((sum, width) => sum + width, 0) - available;
  while (excess > 0) {
    const widest = widths.indexOf(Math.max(...widths));
    if (widths[widest] <= MIN_COLUMN_WIDTH) break;
    widths[widest]--;
    excess--;
  }
  return widths;
}

function pad(text: string, width: number, align: string | null): string {
  const space = Math.max(0, width - Bun.stringWidth(text));
  const before =
    align === "right" ? space : align === "center" ? Math.floor(space / 2) : 0;
  return " ".repeat(before) + text + " ".repeat(space - before);
}

function table({ header, rows, align }: Tokens.Table, width: number): string {
  const titles = header.map(({ tokens }) => chalk.bold(inline(tokens)));
  const body = rows.map((row) => row.map(({ tokens }) => inline(tokens)));
  const natural = titles.map((title, column) =>
    Math.max(
      1,
      ...[title, ...body.map((row) => row[column] ?? "")].map((cell) =>
        Bun.stringWidth(cell),
      ),
    ),
  );
  const borders = 3 * titles.length + 1;
  const widths = fitColumns(natural, width - borders);
  if (widths.reduce((sum, each) => sum + each, borders) > width)
    // Too narrow for columns.
    return body
      .map((row) =>
        row
          .map((cell, column) => wrapWords(`${titles[column]}: ${cell}`, width))
          .join("\n"),
      )
      .join("\n\n");

  const rule = (left: string, middle: string, right: string): string =>
    style.dim(
      left + widths.map((each) => "─".repeat(each + 2)).join(middle) + right,
    );
  const line = (cells: string[]): string => {
    const wrapped = widths.map((each, column) =>
      wrapWords(cells[column] ?? "", each).split("\n"),
    );
    const height = Math.max(...wrapped.map(({ length }) => length));
    const bar = style.dim("│");
    return Array.from({ length: height }, (_, row) => {
      const parts = wrapped.map((cell, column) =>
        pad(cell[row] ?? "", widths[column], align[column]),
      );
      return `${bar} ${parts.join(` ${bar} `)} ${bar}`;
    }).join("\n");
  };
  return [
    rule("┌", "┬", "┐"),
    line(titles),
    rule("├", "┼", "┤"),
    ...body.map(line),
    rule("└", "┴", "┘"),
  ].join("\n");
}

function block(token: Token, width: number): string {
  switch (token.type) {
    case "heading":
      return heading(token as Tokens.Heading, width);
    case "code": {
      const [language = ""] = (token.lang ?? "").split(/\s/);
      const code = wrapExactly(highlight(token.text, language), width - 2);
      return hang("  ", code);
    }
    case "blockquote":
      return blocks(token.tokens ?? [], width - 2)
        .split("\n")
        .map((line) => style.dim("│ ") + chalk.italic(line))
        .join("\n");
    case "list":
      return list(token as Tokens.List, width);
    case "table":
      return table(token as Tokens.Table, width);
    case "hr":
      return style.dim("─".repeat(Math.min(width, 40)));
    case "def":
      return "";
    default:
      return wrapWords(inlineToken(token), width);
  }
}

function blocks(tokens: Token[], width: number, gap = "\n\n"): string {
  // A task's checkbox belongs on the line of its text.
  const [first, second, ...rest] = tokens;
  if (first?.type === "checkbox")
    return blocks(
      [
        {
          type: "text",
          raw: first.raw,
          text: "",
          tokens: second ? [first, second] : [first],
        } as Tokens.Text,
        ...rest,
      ],
      width,
      gap,
    );
  return tokens
    .filter(({ type }) => type !== "space")
    .map((token) => block(token, width))
    .filter((text) => text !== "")
    .join(gap);
}

/** Markdown as text for the terminal. The source must have no control characters. */
export const renderMarkdown = (source: string, width: number): string =>
  blocks(markdownTokens(source), Math.max(width, 20));

/**
 * Splits a reply that is still being written: `finished` will not change any
 * more, whatever follows, and `open` still can.
 */
export function splitFinished(source: string): {
  finished: string;
  open: string;
} {
  const tokens = markdownTokens(source);
  const last = tokens.findLastIndex(({ type }) => type !== "space");
  const open = tokens
    .slice(Math.max(last, 0))
    .map(({ raw }) => raw)
    .join("");
  return source.endsWith(open)
    ? { finished: source.slice(0, source.length - open.length), open }
    : { finished: "", open: source };
}

let lastOpen = { source: "", width: 0, lines: 0, text: "" };

/** The end of a block that is still being written. Kept until it changes. */
export function renderOpen(
  source: string,
  width: number,
  lines: number,
): string {
  if (lines < 1) return "";
  const isSame =
    lastOpen.source === source &&
    lastOpen.width === width &&
    lastOpen.lines === lines;
  if (!isSame)
    lastOpen = { source, width, lines, text: renderEnd(source, width, lines) };
  return lastOpen.text;
}

function renderEnd(source: string, width: number, lines: number): string {
  const all = source.split("\n");
  const fence = /^ {0,3}(```|~~~).*/.exec(all[0]);
  const recent =
    fence && all.length > lines + 1
      ? [all[0], ...all.slice(-lines)].join("\n")
      : source;
  return renderMarkdown(recent, width).split("\n").slice(-lines).join("\n");
}
