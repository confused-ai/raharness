/**
 * Writes to the terminal: finished output, which then belongs to the terminal,
 * and below it a frame that is drawn again and again.
 *
 * A terminal that gets narrower folds the lines that no longer fit, and tells
 * the program later. A frame that was still on its way then ends up in the
 * wrong rows, so nobody knows what is where. Then everything that can be seen
 * is written again, from the top.
 */

import { Graphics, type Placement } from "./graphics";

const BEGIN = "\u001b[?2026h";
const END = "\u001b[?2026l";
const NO_WRAP = "\u001b[?7l";
const WRAP = "\u001b[?7h";
const TOP = "\u001b[H";
const ERASE_REST_OF_LINE = "\u001b[K";
const ERASE_BELOW = "\u001b[J";
/** More lines of finished output than any window shows. */
const MAX_REMEMBERED = 300;

const up = (rows: number): string => (rows > 0 ? `\u001b[${rows}A` : "");

/** The data of a picture takes no room. */
const PICTURE_DATA = /\u001b_G[^\u001b]*\u001b\\/g;

/** A block with a picture has several lines. */
const rowsOf = (line: string, columns: number): number =>
  line
    .replace(PICTURE_DATA, "")
    .split("\r\n")
    .reduce(
      (rows, part) =>
        rows + Math.max(Math.ceil(Bun.stringWidth(part) / columns), 1),
      0,
    );

/** The last lines that take no more than this many rows. */
export function lastLines(
  lines: string[],
  columns: number,
  rows: number,
): string[] {
  let first = lines.length;
  for (let room = rows; first > 0; first--) {
    room -= rowsOf(lines[first - 1], columns);
    if (room < 0) break;
  }
  return lines.slice(first);
}

export class Display {
  /** The frame on the screen. The cursor is in the row below it. */
  private frame: string[] = [];
  /** The end of the finished output that was written. */
  private written: string[] = [];
  /** Finished output that is written above the next frame. */
  private waiting: string[] = [];
  /** Whether lines of the frame no longer fit, so that nothing is in its place. */
  isFolded = false;
  private readonly graphics = new Graphics();

  constructor(private readonly write: (codes: string) => void) {}

  print(text: string): void {
    this.waiting.push(...text.split("\n"));
  }

  /** Lines that belong together, such as those under a picture. */
  printBlock(block: string): void {
    this.waiting.push(block);
  }

  /** To be called for every new width, before the next frame. */
  resized(columns: number): void {
    this.isFolded ||= this.frame.some((line) => rowsOf(line, columns) > 1);
  }

  draw(
    frame: string[],
    { columns, rows }: { columns: number; rows: number },
    picture?: Placement,
  ) {
    const { frame: before, written, waiting, isFolded } = this;
    // What has moved cannot be compared line by line.
    const isMoved = isFolded || waiting.length > 0;
    if (!isMoved && Bun.deepEquals(frame, before)) {
      // Only the picture moves.
      const codes = this.graphics.draw(picture, false);
      if (codes) this.write(BEGIN + codes + END);
      return;
    }
    // What is on the screen must not scroll away with its picture.
    let output = isMoved ? this.graphics.remove() : "";
    output += isFolded ? TOP : `\r${up(before.length)}`;
    if (isMoved) {
      const room = rows - 1 - frame.length;
      const above = isFolded
        ? // What is waiting was never seen, so all of that is written.
          lastLines(
            written,
            columns,
            waiting.reduce((left, line) => left - rowsOf(line, columns), room),
          )
        : [];
      output += ERASE_BELOW;
      for (const line of [...above, ...waiting]) output += `${line}\r\n`;
    }
    // A line that is too long for the window must not take a second row.
    output += NO_WRAP;
    frame.forEach((line, index) => {
      if (isMoved) output += line;
      else if (line !== before[index]) output += line + ERASE_REST_OF_LINE;
      output += "\r\n";
    });
    if (!isMoved && frame.length < before.length) output += ERASE_BELOW;
    output += this.graphics.draw(picture, true);
    this.write(BEGIN + output + WRAP + END);
    this.frame = frame;
    this.written = [...written, ...waiting].slice(-MAX_REMEMBERED);
    this.waiting = [];
    this.isFolded = false;
  }
}
