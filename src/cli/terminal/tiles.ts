/**
 * The parts of what is being made as numbered tiles. Each state has its own
 * border or mark, so that they can be told apart without colors. However many
 * parts there are, they fit into the rows that are given.
 */
import chalk from "chalk";
import { basename } from "node:path";
import { printable } from "../../printable";
import type { Part, PartKind, PartState } from "./blueprint";
import { fill, shine, style, truncate } from "./style";

const TILE = 9;
const TILE_ROWS = 3;
const INDENT = "  ";
const MOST_PER_ROW = 5;
/** Fewer in a row would take too much height. */
const FEWEST_PER_ROW = 3;
const MOST_ROWS = 3;
const BLOCKS_PER_ROW = 10;
const MOST_NOTES = 2;
/** In the summary, more parts than these are not all named. */
const MOST_NAMED = 15;
const MOST_NAME = 200;

/** A hint of what a part holds. */
const SHAPES: Record<PartKind, string> = {
  title: " ▀▀▀▀▀ ",
  text: " ≡≡≡≡  ",
  bullets: " • • • ",
  table: " ▦▦▦▦▦ ",
  chart: " ▂▃▅▆█ ",
  picture: " ▒▒▒▒▒ ",
  code: "  </>  ",
};
const UNKNOWN = "  ···  ";

const BLOCKS: Record<PartState, string> = {
  planned: "□",
  working: "▣",
  drafted: "▪",
  done: "■",
  checked: "✓",
  needs: "✗",
};

/** A file is shown without its folders. */
const plainName = (name: string): string =>
  printable(
    /^[^\s]+\/[^\s/]+\.\w+$/.test(name) ? basename(name) : name,
    MOST_NAME,
  );

function colored(state: PartState, text: string): string {
  if (state === "working" || state === "checked") return style.good(text);
  if (state === "needs") return style.warning(text);
  return state === "done" ? text : style.dim(text);
}

function tile(
  number: number,
  { state, kind }: Part,
  time: number,
  isPointed: boolean,
): string[] {
  const label = String(number);
  const [topLeft, topRight, bottomLeft, bottomRight, across, down] =
    state === "working" ? "╔╗╚╝═║" : state === "planned" ? "┌┐└┘╌╎" : "┌┐└┘─│";
  const edge = isPointed
    ? style.accent
    : state === "working"
      ? style.good
      : state === "needs"
        ? style.warning
        : style.dim;
  const name = isPointed
    ? chalk.inverse(label)
    : state === "planned"
      ? style.dim(label)
      : state === "needs"
        ? style.warning(label)
        : style.strong(label);
  const shape = kind ? SHAPES[kind] : UNKNOWN;
  const body =
    state === "planned"
      ? " ".repeat(TILE - 2)
      : state === "working"
        ? shine(shape, (time / 1.6) % 1)
        : state === "drafted"
          ? style.dim(shape)
          : shape;
  const mark =
    state === "checked"
      ? style.good("✓")
      : state === "needs"
        ? style.warning("✗")
        : edge(across);
  return [
    edge(topLeft) +
      name +
      edge(across.repeat(TILE - 2 - label.length) + topRight),
    edge(down) + body + edge(down),
    edge(bottomLeft + across.repeat(TILE - 4)) +
      mark +
      edge(across + bottomRight),
  ];
}

function grid(
  parts: Part[],
  first: number,
  count: number,
  perRow: number,
  time: number,
  pointed?: number,
): string[] {
  const lines: string[] = [];
  const end = Math.min(first + count, parts.length);
  for (let start = first; start < end; start += perRow) {
    const tiles = parts
      .slice(start, Math.min(start + perRow, end))
      .map((part, at) =>
        tile(start + at + 1, part, time, pointed === start + at + 1),
      );
    for (let row = 0; row < TILE_ROWS; row++)
      lines.push(INDENT + tiles.map((rows) => rows[row]).join(" "));
  }
  return lines;
}

const block = ({ state }: Part): string => colored(state, BLOCKS[state]);

/** Every part as one character, ten to a row. */
function blockLines(parts: Part[]): string[] {
  const lines: string[] = [];
  for (let start = 0; start < parts.length; start += BLOCKS_PER_ROW) {
    const row = parts.slice(start, start + BLOCKS_PER_ROW);
    const range = `${start + 1}-${start + row.length}`;
    lines.push(
      `${INDENT}${style.dim(range.padEnd(6))}${row.map(block).join("")}`,
    );
  }
  return lines;
}

/** The part that is worked on, counted from 1. */
function currentPart(parts: Part[]): number | undefined {
  const at = [
    parts.findIndex(({ state }) => state === "working"),
    parts.findLastIndex(({ state }) => state === "drafted"),
  ].find((index) => index >= 0);
  return at === undefined ? undefined : at + 1;
}

/** One line for all, around the part that matters. */
function stripLine(parts: Part[], at: number, width: number): string {
  const cells = parts.map(
    (part, index) => `${style.dim(String(index + 1))}${block(part)}`,
  );
  const name = `  ${plainName(parts[at - 1].name)}`;
  const room = width - INDENT.length - Math.min(Bun.stringWidth(name), 30);
  let first = at - 1;
  let end = at;
  let used = Bun.stringWidth(cells[first]);
  const fits = (index: number) =>
    used + 1 + Bun.stringWidth(cells[index]) <= room - 4;
  for (let grew = true; grew;) {
    grew = false;
    if (end < cells.length && fits(end)) {
      used += 1 + Bun.stringWidth(cells[end++]);
      grew = true;
    }
    if (first > 0 && fits(first - 1)) {
      used += 1 + Bun.stringWidth(cells[--first]);
      grew = true;
    }
  }
  const shown = cells.slice(first, end).join(" ");
  return truncate(
    `${INDENT}${first > 0 ? style.dim("… ") : ""}${shown}${end < cells.length ? style.dim(" …") : ""}${name}`,
    width,
  );
}

function needLines(parts: Part[], width: number): string[] {
  return parts.flatMap(({ state, name, note }, index) =>
    state === "needs"
      ? truncate(
          style.warning(`${INDENT}✗ #${index + 1} ${plainName(name)}`) +
            (note ? style.dim(`: ${plainName(note)}`) : ""),
          width,
        )
      : [],
  );
}

/**
 * The parts while they are made, in at most `limit` rows. `pointed` is the
 * number that the user is typing about.
 */
export function outlineLines(
  parts: Part[],
  width: number,
  limit: number,
  time: number,
  pointed?: number,
): string[] {
  if (parts.length === 0 || limit < 1) return [];
  const current = currentPart(parts);
  const at = pointed ?? current;
  const under = [
    ...(at
      ? [
          truncate(
            `${INDENT}${style.accent(`#${at}`)} ${style.strong(plainName(parts[at - 1].name))}`,
            width,
          ),
        ]
      : []),
    ...needLines(parts, width).slice(0, MOST_NOTES),
  ];
  const withUnder = (lines: string[]) =>
    [...lines, ...under].slice(0, Math.max(limit, lines.length));
  const perRow = Math.min(MOST_PER_ROW, Math.floor((width - 1) / (TILE + 1)));
  if (perRow >= FEWEST_PER_ROW) {
    const rows = Math.ceil(parts.length / perRow);
    if (rows <= MOST_ROWS && rows * TILE_ROWS <= limit)
      return withUnder(grid(parts, 0, parts.length, perRow, time, pointed));
    // All as blocks, and tiles for the row that matters.
    const blocks = blockLines(parts);
    if (rows > 1 && blocks.length + TILE_ROWS <= limit) {
      const first = Math.floor(((at ?? 1) - 1) / perRow) * perRow;
      return withUnder([
        ...blocks,
        ...grid(parts, first, perRow, perRow, time, pointed),
      ]);
    }
  }
  const strip = stripLine(parts, at ?? 1, width);
  return [strip, ...needLines(parts, width)].slice(0, limit);
}

/** The parts after the work, for the finished output. */
export function summaryLines(
  parts: Part[],
  file: string | undefined,
  width: number,
): string[] {
  if (parts.length === 0) return [];
  const perRow = Math.min(MOST_PER_ROW, Math.floor((width - 1) / (TILE + 1)));
  const lines =
    perRow >= FEWEST_PER_ROW && parts.length <= perRow * MOST_ROWS
      ? grid(parts, 0, parts.length, perRow, 0)
      : blockLines(parts);

  const made = parts.filter(
    ({ state }) => state === "done" || state === "checked",
  ).length;
  const checked = parts.filter(({ state }) => state === "checked").length;
  const names = parts.map(
    ({ name }, index) => `${String(index + 1).padStart(2)} ${plainName(name)}`,
  );
  const isAll = parts.length <= MOST_NAMED;
  // A long list names only what is not made; what needs you is named below.
  const listed = names.filter(
    (_, index) =>
      isAll || !["done", "checked", "needs"].includes(parts[index].state),
  );
  // Two columns, read down.
  const columns = width >= 56 ? 2 : 1;
  const column = Math.floor((width - INDENT.length) / columns);
  const half = Math.ceil(Math.min(listed.length, MOST_NAMED) / columns);
  for (let row = 0; row < half; row++)
    lines.push(
      style.dim(
        INDENT +
          [listed[row], columns > 1 ? listed[row + half] : undefined]
            .map((name) => fill(truncate(name ?? "", column - 1), column))
            .join("")
            .trimEnd(),
      ),
    );
  if (listed.length > MOST_NAMED)
    lines.push(style.dim(`${INDENT}… and ${listed.length - MOST_NAMED} more`));

  const needs = needLines(parts, width);
  if (needs.length > 0)
    lines.push(
      truncate(
        `${INDENT}${style.strong(needs.length > 1 ? "Look at these first:" : "Look at this one first:")}`,
        width,
      ),
      ...needs,
    );
  const counts = [
    made === parts.length ? `${made} made` : `${made} of ${parts.length} made`,
    ...(checked > 0 && file ? [`✓ ${checked} found in ${basename(file)}`] : []),
  ].join(" · ");
  const hint = "#number to change one";
  const together = `${INDENT}${counts} · ${hint}`;
  // A narrow window puts the hint on a line of its own, so it is not cut off.
  const footer =
    Bun.stringWidth(together) <= width
      ? [together]
      : [INDENT + counts, INDENT + hint];
  lines.push(...footer.map((line) => truncate(style.dim(line), width)));
  return lines;
}
