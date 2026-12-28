/** Pictures from shapes, turned into block characters. */

import type { Pixels } from "./graphics";
import { color, type Rgb } from "./style";

/** For real pictures: samples for each of these, in both directions. */
export const SMOOTH_DETAIL = 4;
/** So many samples in each direction become one pixel, which smooths edges. */
const SAMPLES_PER_PIXEL = 2;

/** Dots of a character: it is twice as high as it is wide. */
export const CELL = { width: 6, height: 12 };
export const PUPIL: Rgb = [12, 32, 30];

export type Size = { columns: number; rows: number };

/** A dot of the picture. There are two of them next to each other in a character. */
export type Spot = { column: number; row: number; paint: Rgb };
type Paint = Rgb | ((x: number, y: number) => Rgb);

const QUADRANTS = " ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█";

/** The character for some dots: one bit for each, row by row. */
function block(dots: number, isFine: boolean): string {
  if (!isFine) return QUADRANTS[dots];
  if (dots === 0) return " ";
  if (dots === 0b010101) return "▌";
  if (dots === 0b101010) return "▐";
  if (dots === 0b111111) return "█";
  // The characters that existed before were left out.
  const skipped = 1 + Number(dots > 0b010101) + Number(dots > 0b101010);
  return String.fromCodePoint(0x1fb00 + dots - skipped);
}

/** Settles ties, or the left side would differ from the right one. */
const isBefore = (a: Rgb, b: Rgb): boolean => String(a) < String(b);

const distance = (a: Rgb, b: Rgb): number =>
  (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

/** How wrong a dot looks in another color. A stray dark one stands out most. */
const mistake = (dot: Rgb, shown: Rgb): number =>
  distance(dot, shown) * (shown === PUPIL ? 4 : 1);

/** The middle is at 0, 0 and the head's radius is 1. */
export class Canvas {
  private readonly width: number;
  private readonly height: number;
  private readonly samples: (Rgb | undefined)[];

  constructor(
    { columns, rows }: Size,
    /** Samples for a length of 1. */
    private readonly unit: number,
    /** Where the middle is, from the top. */
    private readonly middle: number,
    readonly isFine: boolean,
    /** Where the middle is, in characters from the left. */
    private readonly center = columns / 2,
    /** Above 1 it becomes a real picture, see `pixels`. */
    readonly detail = 1,
  ) {
    this.width = columns * CELL.width;
    this.height = rows * CELL.height;
    this.samples = new Array(this.width * this.height * detail * detail);
  }

  get isSmooth(): boolean {
    return this.detail > 1;
  }

  ellipse(x: number, y: number, rx: number, ry: number, paint: Paint): void {
    const { unit } = this;
    this.fill(
      this.left + x * unit,
      this.top + y * unit,
      rx * unit,
      ry * unit,
      paint,
    );
  }

  /** The same, but all in characters, from the upper left corner. */
  oval(
    column: number,
    row: number,
    rx: number,
    ry: number,
    paint: Paint,
  ): void {
    const { width, height } = CELL;
    this.fill(column * width, row * height, rx * width, ry * height, paint);
  }

  /** Also in characters. Halves of them have straight edges. */
  box(
    column: number,
    row: number,
    columns: number,
    rows: number,
    paint: Rgb,
  ): void {
    const { width, height } = CELL;
    this.rectangle(
      column * width,
      row * height,
      (column + columns) * width,
      (row + rows) * height,
      paint,
    );
  }

  private rectangle(
    left: number,
    top: number,
    right: number,
    bottom: number,
    paint: Rgb,
  ): void {
    const { detail } = this;
    const stride = this.width * detail;
    const endX = Math.min(Math.round(right * detail), stride);
    const endY = Math.min(Math.round(bottom * detail), this.height * detail);
    for (let y = Math.max(Math.round(top * detail), 0); y < endY; y++)
      for (let x = Math.max(Math.round(left * detail), 0); x < endX; x++)
        this.samples[y * stride + x] = paint;
  }

  private get left(): number {
    return this.center * CELL.width;
  }

  private get top(): number {
    return this.height * this.middle;
  }

  private fill(
    middleX: number,
    middleY: number,
    reachX: number,
    reachY: number,
    paint: Paint,
  ): void {
    if (reachX <= 0 || reachY <= 0) return;
    const { detail } = this;
    const width = this.width * detail;
    const height = this.height * detail;
    const x = middleX * detail;
    const y = middleY * detail;
    const across = reachX * detail;
    const down = reachY * detail;
    const right = Math.min(Math.ceil(x + across), width);
    const bottom = Math.min(Math.ceil(y + down), height);
    for (let row = Math.max(Math.floor(y - down), 0); row < bottom; row++)
      for (
        let column = Math.max(Math.floor(x - across), 0);
        column < right;
        column++
      ) {
        const dx = (column + 0.5 - x) / across;
        const dy = (row + 0.5 - y) / down;
        if (dx * dx + dy * dy <= 1)
          this.samples[row * width + column] =
            typeof paint === "function" ? paint(dx, dy) : paint;
      }
  }

  /** Two by two whole dots: a small round shape would get stray ones. */
  square(x: number, y: number, paint: Rgb): void {
    if (this.isSmooth) return this.ellipse(x, y, 0.13, 0.17, paint);
    const dot = { width: CELL.width / 2, height: this.dotHeight };
    const column = Math.round((this.left + x * this.unit) / dot.width);
    const row = Math.round((this.top + y * this.unit) / dot.height);
    this.ellipse(
      (column * dot.width - this.left) / this.unit,
      (row * dot.height - this.top) / this.unit,
      // Wide enough for the corners as well.
      (dot.width * 1.4) / this.unit,
      (dot.height * 1.4) / this.unit,
      paint,
    );
  }

  private get dotHeight(): number {
    return CELL.height / this.dotRows;
  }

  /** The color that fills most of a dot. Mixing them would blur the edges. */
  private dot(x0: number, y0: number, width0: number, height0: number) {
    const { detail } = this;
    const stride = this.width * detail;
    const [left, top, width, height] = [x0, y0, width0, height0].map(
      (value) => value * detail,
    );
    const first = this.samples[top * stride + left];
    // Most dots have one color, and counting is slow.
    if (this.isOnly(first, left, top, width, height)) return first;
    const counts = new Map<Rgb | undefined, number>();
    for (let y = top; y < top + height; y++)
      for (let x = left; x < left + width; x++) {
        const sample = this.samples[y * stride + x];
        counts.set(sample, (counts.get(sample) ?? 0) + 1);
      }
    const empty = counts.get(undefined) ?? 0;
    if (empty * 2 > width * height) return undefined;
    counts.delete(undefined);
    let best: Rgb | undefined;
    for (const [paint, count] of counts) {
      const more = best ? count - counts.get(best)! : 1;
      if (paint && (more > 0 || (more === 0 && isBefore(paint, best!))))
        best = paint;
    }
    return best;
  }

  private isOnly(
    paint: Rgb | undefined,
    left: number,
    top: number,
    width: number,
    height: number,
  ): boolean {
    const stride = this.width * this.detail;
    for (let y = top; y < top + height; y++)
      for (let x = left; x < left + width; x++)
        if (this.samples[y * stride + x] !== paint) return false;
    return true;
  }

  /** How many dots a character has, from top to bottom. */
  get dotRows(): number {
    return this.isFine ? 3 : 2;
  }

  /** Everything that was drawn, dot by dot, so that it can fly around. */
  spots(): Spot[] {
    const width = CELL.width / 2;
    const height = this.dotHeight;
    const spots: Spot[] = [];
    for (let row = 0; row * height < this.height; row++)
      for (let column = 0; column * width < this.width; column++) {
        const paint = this.dot(column * width, row * height, width, height);
        if (paint) spots.push({ column, row, paint });
      }
    return spots;
  }

  /** Lays another one with the same detail on top, further to the right. */
  paste(other: Canvas, column: number): void {
    const { detail } = this;
    const stride = this.width * detail;
    const otherStride = other.width * detail;
    const shift = Math.round(column * CELL.width * detail);
    other.samples.forEach((sample, index) => {
      if (!sample) return;
      const x = (index % otherStride) + shift;
      const at = Math.floor(index / otherStride) * stride + x;
      if (x >= 0 && x < stride && at < this.samples.length)
        this.samples[at] = sample;
    });
  }

  clear(): void {
    this.samples.fill(undefined);
  }

  /** Fills a single dot. */
  plot({ column, row, paint }: Spot): void {
    const width = CELL.width / 2;
    const height = this.dotHeight;
    // A real picture can show them between their places as well.
    const snap = (value: number) => (this.isSmooth ? value : Math.round(value));
    const left = snap(column) * width;
    const top = snap(row) * height;
    if (left < 0 || left >= this.width || top < 0 || top >= this.height) return;
    this.rectangle(left, top, left + width, top + height, paint);
  }

  /** The picture itself, with the share of each pixel that is covered. */
  pixels(): Pixels {
    const stride = this.width * this.detail;
    const width = Math.floor(stride / SAMPLES_PER_PIXEL);
    const height = Math.floor((this.height * this.detail) / SAMPLES_PER_PIXEL);
    const data = new Uint8Array(width * height * 4);
    const all = SAMPLES_PER_PIXEL * SAMPLES_PER_PIXEL;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        let red = 0;
        let green = 0;
        let blue = 0;
        let filled = 0;
        for (let below = 0; below < SAMPLES_PER_PIXEL; below++)
          for (let beside = 0; beside < SAMPLES_PER_PIXEL; beside++) {
            const sample =
              this.samples[
                (y * SAMPLES_PER_PIXEL + below) * stride +
                  x * SAMPLES_PER_PIXEL +
                  beside
              ];
            if (!sample) continue;
            red += sample[0];
            green += sample[1];
            blue += sample[2];
            filled++;
          }
        if (filled === 0) continue;
        const at = (y * width + x) * 4;
        data[at] = red / filled;
        data[at + 1] = green / filled;
        data[at + 2] = blue / filled;
        data[at + 3] = (filled * 255) / all;
      }
    return { width, height, data };
  }

  /** Where a character is, seen from the middle, for `ellipse`. */
  placeOf(column: number, row: number): [x: number, y: number] {
    return [
      (column * CELL.width - this.left) / this.unit,
      (row * CELL.height - this.top) / this.unit,
    ];
  }

  /** The other way around: the character of a place, from the upper left. */
  cellOf(x: number, y: number): [column: number, row: number] {
    return [
      (this.left + x * this.unit) / CELL.width,
      (this.top + y * this.unit) / CELL.height,
    ];
  }

  lines(): string[] {
    const width = CELL.width / 2;
    const height = this.dotHeight;
    const lines: string[] = [];
    for (let top = 0; top < this.height; top += CELL.height) {
      let line = "";
      let run = "";
      let paint: ((text: string) => string) | undefined;
      let key = "";
      const flush = () => {
        line += paint ? paint(run) : run;
        run = "";
      };
      for (let left = 0; left < this.width; left += CELL.width) {
        const dots: (Rgb | undefined)[] = [];
        for (let y = top; y < top + CELL.height; y += height)
          for (const x of [left, left + width])
            dots.push(this.dot(x, y, width, height));
        const [front, back] = twoColors(dots);
        const bits = dots.reduce(
          (bits, dot, index) =>
            dot && (!back || mistake(dot, front!) <= mistake(dot, back))
              ? bits | (1 << index)
              : bits,
          0,
        );
        const nextKey = `${front}/${back}`;
        if (nextKey !== key) {
          flush();
          key = nextKey;
          const inFront = front && color.rgb(...front);
          paint = inFront && back ? inFront.bgRgb(...back) : inFront;
        }
        run += block(bits, this.isFine);
      }
      flush();
      lines.push(line);
    }
    return lines;
  }
}

/**
 * A character has only two colors, or one if a part of it is empty. These are
 * the ones that come closest to its dots.
 */
function twoColors(dots: (Rgb | undefined)[]): [Rgb?, Rgb?] {
  const filled = dots.filter((dot) => dot !== undefined);
  const choices = [...new Set(filled)].sort((a, b) =>
    isBefore(a, b) ? -1 : 1,
  );
  if (choices.length < 2) return [choices[0]];
  const canHaveTwo = filled.length === dots.length;
  let best: [Rgb?, Rgb?] = [];
  let least = Infinity;
  for (const front of choices)
    for (const back of canHaveTwo ? choices : [front]) {
      let error = 0;
      for (const dot of filled)
        error += Math.min(mistake(dot, front), mistake(dot, back));
      if (error >= least) continue;
      least = error;
      best = canHaveTwo && front !== back ? [front, back] : [front];
    }
  return best;
}
