/**
 * The end of good work: confetti that is shot up, comes together to a word,
 * and then falls down.
 */

import type { Canvas, Size } from "./canvas";
import { bump, chance, clamp, ease, easeOut, half } from "./motion";
import type { Rgb } from "./style";

export type Word = "DONE" | "PASSED" | "SHIPPED";

/** How long it takes until nothing of it is left. */
export const FINALE_SECONDS = 5.4;
/** When the word flies apart. */
const BURST_AT = 2.9;
const FLIGHT_SECONDS = 0.75;
const RISE_SECONDS = 0.55;
/** When pieces are shot up that do not belong to the word. */
const SHOTS = [0, 0.35, BURST_AT];
/** Free characters between the word and the octopus, and on the other side. */
const MARGIN = 5;
/** Half the width of the octopus, in characters. */
const OCTOPUS_REACH = 9;

const COLORS: Rgb[] = [
  [255, 107, 94],
  [250, 196, 60],
  [46, 204, 144],
  [70, 140, 235],
  [160, 120, 240],
];
const SHINE: Rgb = [255, 236, 160];

const LETTERS: Record<string, string[]> = {
  A: [" ### ", "#   #", "#   #", "#####", "#   #", "#   #", "#   #"],
  D: ["#### ", "#   #", "#   #", "#   #", "#   #", "#   #", "#### "],
  E: ["#####", "#    ", "#    ", "#### ", "#    ", "#    ", "#####"],
  H: ["#   #", "#   #", "#   #", "#####", "#   #", "#   #", "#   #"],
  I: ["###", " # ", " # ", " # ", " # ", " # ", "###"],
  N: ["#   #", "##  #", "##  #", "# # #", "#  ##", "#  ##", "#   #"],
  O: [" ### ", "#   #", "#   #", "#   #", "#   #", "#   #", " ### "],
  P: ["#### ", "#   #", "#   #", "#### ", "#    ", "#    ", "#    "],
  S: [" ####", "#    ", "#    ", " ### ", "    #", "    #", "#### "],
};

type Pixel = { column: number; row: number; letter: number };

/** The pixels of a word, each as wide as a character, and its width. */
function spell(word: string): { pixels: Pixel[]; width: number } {
  const pixels: Pixel[] = [];
  let left = 0;
  [...word].forEach((char, letter) => {
    const rows = LETTERS[char];
    rows.forEach((line, row) =>
      [...line].forEach((mark, at) => {
        if (mark === "#") pixels.push({ column: left + at, row, letter });
      }),
    );
    left += rows[0].length + 1;
  });
  return { pixels, width: left - 1 };
}

/** `from` is the middle of the octopus, in characters from the left. */
export function drawFinale(
  canvas: Canvas,
  { columns, rows }: Size,
  from: number,
  age: number,
  word: Word,
): void {
  const { pixels, width } = spell(word);
  const free = from - OCTOPUS_REACH;
  const fits = width + 2 * MARGIN <= free;
  const left = Math.round(Math.max(free - width - 2 * MARGIN, MARGIN));
  const isInWord = (column: number): boolean =>
    fits && column > left - 2 && column < left + width + 1;

  const pieces = Math.round(columns * 1.5);
  for (let piece = 0; piece < pieces; piece++) {
    const shot = SHOTS[piece % SHOTS.length];
    const flying = age - shot - chance(piece, 1) * 0.2;
    if (flying < 0) continue;
    const target = ((piece + chance(piece, 2)) / pieces) * columns;
    const top = chance(piece, 3) * 2 - 0.8;
    const falling = Math.max(flying - RISE_SECONDS, 0);
    const rising = 1 - (1 - clamp(flying / RISE_SECONDS)) ** 2;
    const across = 1 - (1 - clamp(flying / 1.1)) ** 3;
    const row = 3 + (top - 3) * rising + falling * (3.7 + chance(piece, 4) * 2);
    // Gravity would be faster than paper falls, so it only flutters.
    const flutter = Math.sin(falling * 5 + piece) * 0.9;
    const column = from + (target - from) * across + flutter;
    if (row < 0 || row >= rows) continue;
    // The word has to be easy to read.
    if (age < BURST_AT && isInWord(column)) continue;
    // Seen from the side it is narrow.
    const isWide = Math.sin(flying * 9 + piece * 2) > 0;
    const paint = COLORS[piece % COLORS.length];
    canvas.box(half(column), half(row), isWide ? 1 : 0.5, 0.5, paint);
  }
  if (!fits) return;

  /** Close to a square in both kinds of characters. */
  const height = canvas.isFine ? 2 / 3 : 1 / 2;
  const top = canvas.isFine ? 2 / 3 : 1;
  /** A light that goes over the word once it is complete. */
  const light = left - 6 + ((age - 1.6) / 0.7) * (width + 12);
  pixels.forEach(({ column, row, letter }, index) => {
    const start = 0.1 + (1 - column / width) * 0.35 + chance(index, 1) * 0.25;
    const part = clamp((age - start) / FLIGHT_SECONDS);
    if (part <= 0) return;
    const goal = { column: left + column, row: top + row * height };
    let x = from + (goal.column - from) * easeOut(part);
    let y = 3 + (goal.row - 3) * ease(part) - bump(part) * 2.2;
    const apart = age - BURST_AT - chance(index, 2) * 0.12;
    if (apart > 0) {
      const push = (column - width / 2) * 0.7 + (chance(index, 3) - 0.5) * 16;
      x += push * (1 - Math.exp(-apart * 2.2));
      y += (chance(index, 4) - 1) * 5 * apart + 5.5 * apart ** 2;
    }
    if (y >= rows || y < 0) return;
    const isLit = apart <= 0 && Math.abs(goal.column - row * 0.6 - light) < 2;
    const paint = isLit ? SHINE : COLORS[letter % COLORS.length];
    const snap = (value: number) => Math.round(value / height) * height;
    canvas.box(
      Math.round(x),
      part < 1 || apart > 0 ? snap(y) : y,
      apart > 0.5 && index % 2 === 0 ? 0.5 : 1,
      height,
      paint,
    );
  });
}

