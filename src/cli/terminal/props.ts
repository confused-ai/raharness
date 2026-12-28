/**
 * What the octopus has next to it, so that each kind of work looks different:
 * a book, a magnifying glass, a small terminal and so on. They show what is
 * really read, changed or printed, and turn into each other dot by dot.
 */

import { Canvas, PUPIL } from "./canvas";
import {
  between,
  blend,
  bump,
  chance,
  clamp,
  ease,
  half,
  TURN,
  wave,
} from "./motion";
import type { Shape, Tone } from "./shapes";
import type { Rgb } from "./style";

/** The free characters to the left of the octopus, over its full height. */
export const PROP_COLUMNS = 12;
const PROP_SIZE = { columns: PROP_COLUMNS, rows: 6 };

const PAPER: Rgb = [246, 240, 224];
const FOLD: Rgb = [214, 204, 180];
const INK: Rgb = [150, 160, 170];
const STEEL: Rgb = [140, 156, 176];
const GLASS: Rgb = [206, 238, 250];
const SCREEN: Rgb = [40, 52, 66];
const FRAME: Rgb = [92, 108, 128];
const CLOUD: Rgb = [170, 214, 240];
const BLUE: Rgb = [70, 140, 235];
const INDIGO: Rgb = [52, 78, 150];
const GREEN: Rgb = [46, 184, 120];
const RED: Rgb = [235, 87, 87];
const YELLOW: Rgb = [250, 196, 60];
const CORAL: Rgb = [255, 107, 94];
const VIOLET: Rgb = [160, 120, 240];
const MINT: Rgb = [63, 217, 164];

/** How long one prop takes to turn into another, in seconds. */
export const MORPH_SECONDS = 0.42;
/** Where the dots come from and go to if there is no other prop. */
const OCTOPUS_AT = { column: 20, row: 2.6 };

/** What the work is about. */
export type Detail = {
  /** Another one is another piece of work, even if it is of the same kind. */
  id?: string;
  /** Made-up ones are drawn without them. */
  shapes?: Shape[];
  /** Once it is known. */
  outcome?: "good" | "bad";
};

/** `age` counts from when it appeared; `count` is how many helpers there are. */
type Moment = Detail & { age: number; time: number; count: number };
/** A place in characters, from the upper left. */
type Place = [column: number, row: number];

const shape = (length: number, tone: Tone = "plain", indent = 0): Shape => ({
  indent,
  length,
  tone,
});

const TONES: Record<Tone, Rgb> = {
  plain: INK,
  head: INDIGO,
  comment: MINT,
  added: GREEN,
  removed: RED,
  good: MINT,
  bad: RED,
  command: PAPER,
};

/** This many characters of a line are as wide as one of the picture. */
const SCALE = 8;

/** A line of text, cut off where there is no more room. */
function drawShape(
  canvas: Canvas,
  { indent, length }: Shape,
  [column, row]: Place,
  room: number,
  paint: Rgb,
  part = 1,
): number {
  const start = half(Math.min(indent / SCALE, room / 2));
  const full = Math.max(half(length / SCALE), 0.5);
  const shown = half(Math.min(full, room - start) * clamp(part));
  if (shown > 0) canvas.box(column + start, row, shown, 0.5, paint);
  return column + start + shown;
}

/** Thinks of something, looks at it from all sides, and has an idea. */
function thought(canvas: Canvas, { age }: Moment): void {
  const breath = 1 + 0.05 * wave(age, 2.4);
  canvas.oval(3, 2.4, 2.4 * breath, 1.2 * breath, CLOUD);
  canvas.oval(5.4, 1.9, 2.8 * breath, 1.6 * breath, CLOUD);
  canvas.oval(7.6, 2.5, 2.5 * breath, 1.2 * breath, CLOUD);
  canvas.oval(9.6, 4.2, 0.9, 0.42, CLOUD);
  canvas.oval(11, 5, 0.6, 0.3, CLOUD);
  const idea = Math.floor(age / 2.4) % 3;
  const at = age % 2.4;
  if (idea === 0)
    // The dots light up one after the other.
    [3, 5, 7].forEach((column, index) => {
      const isLit = Math.floor(at / 0.3) % 4 === index;
      canvas.box(column, isLit ? 1.5 : 2, 1, 0.5, isLit ? VIOLET : INDIGO);
    });
  else if (idea === 1)
    [4.5, 6].forEach((length, index) =>
      canvas.box(
        3 - index * 0.5,
        1.5 + index,
        half(clamp(at * 1.8 - index * 0.8) * length),
        0.5,
        index === 1 ? VIOLET : INDIGO,
      ),
    );
  else {
    const isOn = at > 0.5;
    canvas.oval(5.5, 1.8, 1.6, 0.8, isOn ? YELLOW : STEEL);
    canvas.box(5, 2.5, 1, 0.5, INDIGO);
    if (isOn && at % 0.8 < 0.5)
      for (const column of [2.5, 7.5]) canvas.box(column, 1.5, 1, 0.5, YELLOW);
  }
}

const BOOK_LINES = 3;
/** How long it reads a line, and how long two pages. */
const LINE_SECONDS = 0.45;
const PAGES_SECONDS = LINE_SECONDS * BOOK_LINES * 2;
const FLIP_SECONDS = 0.4;
const SOME_TEXT = [30, 22, 34, 26, 32, 18, 28, 34, 24, 30, 20, 32].map(
  (length, index) => shape(length, "plain", index % 3 === 0 ? 0 : 6),
);

/** The line that is being read, and how far. The eyes follow it. */
export function readingAt(age: number): { line: number; along: number } {
  const lines = (age % PAGES_SECONDS) / LINE_SECONDS;
  return { line: Math.floor(lines), along: lines % 1 };
}

function book(canvas: Canvas, { age, shapes = SOME_TEXT }: Moment): Place {
  canvas.box(0.5, 1, 11, 4.5, CORAL);
  canvas.box(1, 1, 5, 4, PAPER);
  canvas.box(6, 1, 5, 4, PAPER);
  const perSpread = BOOK_LINES * 2;
  const spreads = Math.max(Math.ceil(shapes.length / perSpread), 1);
  const spread = Math.floor(age / PAGES_SECONDS) % spreads;
  const { line } = readingAt(age);
  shapes
    .slice(spread * perSpread, (spread + 1) * perSpread)
    .forEach((text, index) => {
      const isRight = index >= BOOK_LINES;
      const place: Place = [isRight ? 6.5 : 1.5, 1.5 + (index % BOOK_LINES)];
      const paint = index === line ? BLUE : TONES[text.tone];
      drawShape(canvas, text, place, 4, paint);
    });
  // The page goes over, from the right to the left.
  const flip = ((age % PAGES_SECONDS) - PAGES_SECONDS) / FLIP_SECONDS + 1;
  if (flip > 0 && spreads > 1) {
    const reach = half(Math.cos(flip * Math.PI) * 5);
    canvas.box(Math.min(6, 6 + reach), 1, Math.abs(reach), 4, FOLD);
  }
  canvas.box(5.5, 1, 1, 4.5, FOLD);
  return [11.7, 4.4];
}

const SOME_FILES = [56, 40, 64, 48, 56].map((length) => shape(length));

function magnifier(
  canvas: Canvas,
  { age, shapes = SOME_FILES }: Moment,
): Place {
  const kinds = [YELLOW, MINT, CORAL, GREEN, VIOLET];
  // What was found goes past, if there is more of it than room.
  const first = Math.floor(age / 0.5) % Math.max(shapes.length - 4, 1);
  shapes.slice(first, first + kinds.length).forEach((text, row) => {
    canvas.box(1, row + 0.5, 1, 0.5, kinds[(first + row) % kinds.length]);
    drawShape(canvas, { ...text, indent: 0 }, [2.5, row + 0.5], 8.5, INK);
  });
  const [column, row] = magnifierAt(age);
  for (let part = 0; part <= 1; part += 0.2)
    canvas.oval(column + 2 + part * 2, row + 1 + part, 0.6, 0.3, YELLOW);
  canvas.oval(column, row, 2.7, 1.35, BLUE);
  canvas.oval(column, row, 1.9, 0.95, GLASS);
  if (shapes.length > 0)
    canvas.box(half(column - 1), half(row - 0.2), 2, 0.5, CORAL);
  return [column + 4.2, row + 2.1];
}

const magnifierAt = (age: number): Place => [
  5 + 2.4 * wave(age, 2.6),
  2.2 + 0.9 * wave(age, 3.9),
];

const SOME_CHANGES = [
  shape(44, "removed"),
  shape(56, "added"),
  shape(36, "added", 8),
  shape(52, "removed"),
  shape(40, "added"),
];
const CHANGE_ROWS = 4;

/** What goes is taken out in red, and what is new is written in green. */
function pencil(canvas: Canvas, { age, shapes }: Moment): Place {
  const lines = shapes ?? SOME_CHANGES;
  // Long changes are written faster, so that most of them can be seen.
  const seconds = clamp(2 / Math.max(lines.length, 1), 0.08, 0.45);
  const total = lines.length * seconds;
  // Only the made-up change is written again and again.
  const at = (shapes ? age : age % (total + 0.8)) / seconds;
  const current = clamp(Math.floor(at), 0, Math.max(lines.length - 1, 0));
  const first = Math.max(current - CHANGE_ROWS + 1, 0);
  canvas.box(0.5, 0.5, 10, 0.5, STEEL);
  canvas.box(0.5, 1, 10, 4.5, PAPER);
  let tip: Place = [1.5, 1.5];
  lines.slice(first, first + CHANGE_ROWS).forEach((line, index) => {
    const part = clamp((at - first - index) * 1.15);
    const place: Place = [1.5, 1.5 + index];
    const isRemoved = line.tone === "removed";
    if (isRemoved) drawShape(canvas, line, place, 8, INK);
    const end = drawShape(canvas, line, place, 8, TONES[line.tone], part);
    if (first + index === current) tip = [end, place[1]];
  });
  const [column, row] = tip;
  const shake = at < lines.length ? 0.15 * wave(age, 0.16) : 0;
  for (let step = 0; step <= 1; step += 0.1)
    canvas.oval(
      column + 0.6 + step * 2.6,
      row + 0.1 - step * 1.3 + shake,
      0.6,
      0.3,
      step > 0.85 ? CORAL : YELLOW,
    );
  canvas.box(column, row, 0.5, 0.5, PUPIL);
  return [column + 3.4, row - 1.2 + shake];
}

const SOME_OUTPUT = [40, 28, 60, 40, 20, 56].map((length, index) =>
  shape(length, index % 3 === 2 ? "good" : "plain"),
);
const OUTPUT_ROWS = 4;

function terminal(
  canvas: Canvas,
  { age, time, shapes, outcome }: Moment,
): Place {
  const frame = outcome === "bad" ? RED : outcome === "good" ? GREEN : FRAME;
  canvas.box(0, 0, 11, 1, frame);
  canvas.box(0, 1, 11, 4.5, SCREEN);
  [CORAL, YELLOW, MINT].forEach((light, index) =>
    canvas.box(1 + index, 0.5, 0.5, 0.5, outcome ? PAPER : light),
  );
  let lines = shapes;
  let typed = clamp(age / 0.5);
  if (!lines) {
    const line = Math.floor(age / 0.6);
    typed = clamp(((age % 0.6) / 0.6) * 1.4);
    lines = Array.from(
      { length: line + 1 },
      (_, index) => SOME_OUTPUT[index % SOME_OUTPUT.length],
    );
  }
  // The command stays above what it printed last.
  const [command, ...printed] = lines.slice(shapes ? 0 : -OUTPUT_ROWS);
  const shown = [command, ...printed.slice(1 - OUTPUT_ROWS)].filter(Boolean);
  let end: Place = [2, 1.5];
  shown.forEach((line, index) => {
    const row = 1.5 + index;
    const isTyped = index === (shapes ? 0 : shown.length - 1);
    const isCommand = line.tone === "command" || !shapes;
    if (isCommand) canvas.box(0.5, row, 1, 0.5, MINT);
    const place: Place = [isCommand ? 2 : 0.5, row];
    const room = 10 - place[0];
    const paint = TONES[line.tone];
    end = [
      drawShape(canvas, line, place, room, paint, isTyped ? typed : 1) + 0.5,
      row,
    ];
  });
  if (!outcome && time % 0.5 < 0.3) canvas.box(...end, 0.5, 0.5, PAPER);
  // It types, until there is nothing more to wait for.
  return [11, 4.8 + (outcome ? 0 : 0.35 * Math.abs(wave(time, 0.34)))];
}

function globe(canvas: Canvas, { age }: Moment): Place {
  const angle = age * 1.7;
  const x = 5.5 + Math.cos(angle) * 5.2;
  const y = 2.9 + Math.sin(angle) * 0.9 - Math.cos(angle) * 1.1;
  const drawSatellite = () => canvas.oval(x, y, 0.7, 0.35, YELLOW);
  const isBehind = Math.sin(angle) < 0;
  if (isBehind) drawSatellite();
  canvas.oval(5.5, 2.9, 4.6, 2.3, (dx, dy) => {
    const deep = Math.sqrt(Math.max(1 - dx * dx - dy * dy, 0));
    const along = Math.atan2(dx, deep) + age * 1.1;
    const land =
      Math.sin(along * 2 + dy * 2.5) * Math.cos(dy * 3 - along) +
      0.35 * Math.sin(along * 5);
    return land > 0.2 ? GREEN : BLUE;
  });
  if (!isBehind) drawSatellite();
  return [9.6, 4.6];
}

/** One little octopus for each agent that helps. */
function babies(canvas: Canvas, { age, time, count }: Moment): void {
  const shown = Math.min(Math.max(count, 1), 3);
  const places = [[6], [3.5, 8.5], [2, 6, 10]][shown - 1];
  places.forEach((column, index) => {
    const paint = [CORAL, YELLOW, VIOLET][index];
    const grown = clamp((age - index * 0.15) / 0.3);
    const up = Math.abs(wave(time + index * 0.21, 1.1)) * 0.9;
    const row = 3.9 - up;
    for (const leg of [-1.5, -0.5, 0.5, 1.5]) {
      const kick = 0.25 * wave(time + index, 0.5) * Math.sign(leg);
      canvas.oval(column + leg * 0.9 + kick, row + 1, 0.4, 0.55 * grown, paint);
    }
    canvas.oval(column, row, 1.8 * grown, 0.95 * grown, paint);
    if (grown < 1) return;
    canvas.box(half(column - 1), half(row - 0.2), 0.5, 0.5, PUPIL);
    canvas.box(half(column + 0.5), half(row - 0.2), 0.5, 0.5, PUPIL);
  });
}

function gears(canvas: Canvas, { age }: Moment): Place {
  const gear = (
    [column, row]: [number, number],
    radius: number,
    turn: number,
    paint: Rgb,
  ) => {
    for (let tooth = 0; tooth < 6; tooth++) {
      const angle = turn + (tooth / 6) * TURN;
      const x = column + Math.cos(angle) * radius * 2;
      const y = row + Math.sin(angle) * radius;
      canvas.oval(x, y, 0.75, 0.38, paint);
    }
    canvas.oval(column, row, radius * 1.8, radius * 0.9, paint);
    canvas.oval(column, row, radius * 0.7, radius * 0.35, PUPIL);
  };
  gear([4, 2.3], 1.6, age * 1.4, STEEL);
  gear([8.9, 4.1], 1.05, 0.5 - age * 2.1, YELLOW);
  // Its arm turns the small one.
  const crank = 0.5 - age * 2.1;
  return [9.2 + Math.cos(crank) * 1.2, 4 + Math.sin(crank) * 0.6];
}

const SOME_WORDS = [64, 52, 60].map((length) => shape(length));

/** A speech bubble in which the answer is written. */
function speech(canvas: Canvas, { age, shapes }: Moment): Place {
  canvas.box(1, 0.5, 9, 4, CLOUD);
  canvas.box(0.5, 1, 10, 3, CLOUD);
  canvas.box(9, 4.5, 1.5, 0.5, CLOUD);
  canvas.box(10, 5, 1, 0.5, CLOUD);
  const at = (age % 3.6) / 1.05;
  (shapes ?? SOME_WORDS).forEach((line, index) => {
    if (line.length === 0) return;
    const part = shapes ? 1 : at - index;
    drawShape(canvas, line, [1.5, 1 + index], 8, INDIGO, part);
  });
  return [10.8, 3 + 0.3 * wave(age, 0.4)];
}

/** In one round stroke, which only a real picture can show. */
function roundQuestionMark(canvas: Canvas, row: number): void {
  const dab = (column: number, at: number) =>
    canvas.oval(column, row + at, 0.8, 0.4, YELLOW);
  // Around from the left, over the top, and back to below the middle.
  for (let part = 0; part <= 1; part += 0.025) {
    const angle = Math.PI * (1 + part * 1.5);
    dab(6 + Math.cos(angle) * 2.1, 1.05 + Math.sin(angle) * 0.85);
  }
  for (let at = 1.9; at <= 2.6; at += 0.05) dab(6, at);
  canvas.oval(6, row + 3.65, 1, 0.5, YELLOW);
}

function questionMark(canvas: Canvas, { age }: Moment): void {
  if (canvas.isSmooth)
    return roundQuestionMark(canvas, 0.75 + 0.3 * wave(age, 1.4));
  const row = 0.5 + half(0.5 + 0.5 * wave(age, 1.4));
  canvas.box(4, row, 4, 0.5, YELLOW);
  canvas.box(3, row + 0.5, 2, 0.5, YELLOW);
  canvas.box(7, row + 0.5, 2, 1, YELLOW);
  canvas.box(6, row + 1.5, 2, 0.5, YELLOW);
  canvas.box(5, row + 2, 2, 1, YELLOW);
  canvas.box(5, row + 3.5, 2, 0.5, YELLOW);
}

/** When the fish comes by, and how long it stays, in seconds. */
const FISH_EVERY = 45;
const FISH_AFTER = 7;
const FISH_SECONDS = 6;

/** Where the fish is while nothing is to be done; undefined if it is away. */
export function fishAt(age: number): Place | undefined {
  const part = ((age % FISH_EVERY) - FISH_AFTER) / FISH_SECONDS;
  if (part <= 0 || part >= 1) return undefined;
  // It comes close, has a look at the octopus, and leaves again.
  const near = ease(Math.min(part, 1 - part) * 2.4);
  return [between(-3, 8.4, near), 2.8 + 0.5 * wave(age, 2.2)];
}

function fish(canvas: Canvas, { age }: Moment): void {
  const place = fishAt(age);
  if (!place) return;
  const [column, row] = place;
  const isLeaving = ((age % FISH_EVERY) - FISH_AFTER) / FISH_SECONDS > 0.55;
  const ahead = isLeaving ? -1 : 1;
  const flick = 0.35 * wave(age, 0.4);
  canvas.oval(column - ahead * 2.3, row + flick, 0.8, 0.65, CORAL);
  canvas.oval(column, row, 2.1, 0.8, YELLOW);
  canvas.box(half(column - 0.2), half(row - 0.75), 0.5, 1.5, CORAL);
  canvas.box(half(column + ahead * 1.1), half(row - 0.3), 0.5, 0.5, PUPIL);
}

/** Nothing moves while it sleeps, as nothing is drawn then. */
function snore(canvas: Canvas): void {
  const letter = (column: number, row: number, paint: Rgb) => {
    canvas.box(column, row, 2, 0.5, paint);
    canvas.box(column + 1, row + 0.5, 0.5, 0.5, paint);
    canvas.box(column + 0.5, row + 1, 0.5, 0.5, paint);
    canvas.box(column, row + 1.5, 2, 0.5, paint);
  };
  letter(9, 2, STEEL);
  letter(6, 0, FRAME);
}

/** They return where the octopus holds them, if it does. */
const PROPS: Partial<
  Record<string, (canvas: Canvas, moment: Moment) => Place | void>
> = {
  idle: fish,
  asleep: snore,
  thinking: thought,
  reading: book,
  searching: magnifier,
  editing: pencil,
  running: terminal,
  browsing: globe,
  delegating: babies,
  using: gears,
  writing: speech,
  asking: questionMark,
};

type Shown = { mood: string; age: number; detail?: Detail };

/** A prop by itself, and where it is held. */
function propOf(
  { mood, age, detail }: Shown,
  time: number,
  count: number,
  { isFine, detail: smoothness }: Canvas,
): { canvas: Canvas; grip?: Place } {
  const { columns } = PROP_SIZE;
  const canvas = new Canvas(PROP_SIZE, 1, 0, isFine, columns / 2, smoothness);
  const grip = PROPS[mood]?.(canvas, { ...detail, age, time, count });
  return { canvas, grip: grip ?? undefined };
}

/**
 * Draws the prop of a mood. At first the dots of the one before fly to where
 * they belong now; without another prop they come from the octopus or go to it.
 * Returns where the octopus holds the props.
 */
export function drawProp(
  canvas: Canvas,
  { before, ...shown }: Shown & { before?: Shown },
  time: number,
  count: number,
  /** The first character of the stage. */
  left: number,
): { grip?: Place; gripBefore?: Place } {
  const { age } = shown;
  const now = propOf(shown, time, count, canvas);
  const spots = now.canvas.spots();
  const put = (column: number, row: number, paint: Rgb) =>
    canvas.plot({ column: column + left * 2, row, paint });
  if (!before || age >= MORPH_SECONDS) {
    // A real picture keeps every edge, the blocks are put together from dots.
    if (canvas.isSmooth) canvas.paste(now.canvas, left);
    else for (const { column, row, paint } of spots) put(column, row, paint);
    return { grip: now.grip };
  }
  const last = propOf(
    { ...before, age: before.age + age },
    time,
    count,
    canvas,
  );
  const from = last.canvas.spots();
  const home = {
    column: OCTOPUS_AT.column * 2,
    row: OCTOPUS_AT.row * canvas.dotRows,
  };
  const dots = Math.max(from.length, spots.length);
  for (let index = 0; index < dots; index++) {
    const pick = <T>(all: T[]): T | undefined =>
      all[Math.floor((index / dots) * all.length)];
    const start = pick(from);
    const end = pick(spots);
    const paint = start?.paint ?? end!.paint;
    const late = chance(index, 5) * 0.4;
    const part = ease((age / MORPH_SECONDS - late) / (1 - late));
    const a = start ?? { ...home, paint };
    const b = end ?? { ...home, paint };
    // Not straight, but in a whirl.
    const away = bump(part) * (2 + chance(index, 6) * 4);
    const angle = part * 4 + chance(index, 7) * TURN;
    put(
      between(a.column, b.column, part) + Math.cos(angle) * away,
      between(a.row, b.row, part) + Math.sin(angle) * away * 0.6,
      part <= 0 ? a.paint : part >= 1 ? b.paint : blend(a.paint, b.paint, part),
    );
  }
  return { grip: now.grip, gripBefore: last.grip };
}
