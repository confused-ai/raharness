/**
 * The mascot of Raharness: an octopus in a harness, whose buckle is a lamp. It
 * is drawn from shapes for every frame, so it can move freely, and then turned
 * into block characters: six dots each, or four where a font may lack those.
 */

import { Canvas, CELL, PUPIL, SMOOTH_DETAIL, type Size } from "./canvas";
import { drawFinale, FINALE_SECONDS, type Word } from "./finale";
import {
  between,
  blend,
  bump,
  chance,
  clamp,
  ease,
  easeOut,
  swing,
  TURN,
  wave,
} from "./motion";
import {
  type Detail,
  drawProp,
  fishAt,
  PROP_COLUMNS,
  readingAt,
} from "./props";
import type { Pixels } from "./graphics";
import { hasFineBlocks, type Rgb } from "./style";

export const TRICKS = ["wave", "spin", "dance", "juggle", "jet"] as const;
export type Trick = (typeof TRICKS)[number];

export type Mood =
  | Trick
  | "starting"
  | "idle"
  | "asleep"
  | "thinking"
  | "reading"
  | "searching"
  | "editing"
  | "running"
  | "browsing"
  | "delegating"
  | "using"
  | "writing"
  | "asking"
  | "stopping"
  | "done"
  | "cheering"
  | "sad";

export type Octopus = {
  mood: Mood;
  /** Seconds since the mood began. */
  age: number;
  /** Where it looks, from -1 to 1, when the mood leaves that open. */
  gaze?: number;
  /** How many arms are at work; their tips are lit. */
  busyArms?: number;
  /** How many agents help. */
  helpers?: number;
  /** What it works on. */
  detail?: Detail;
  /** What the confetti says at the end. */
  word?: Word;
  /** What it did just before, as it moves smoothly from one to the other. */
  before?: Pick<Octopus, "mood" | "age" | "detail">;
};

/** How long the moods last that end by themselves, in seconds. */
export const LASTS: Partial<Record<Mood, number>> = {
  starting: 1.2,
  wave: 3,
  spin: 2.4,
  dance: 5,
  juggle: 5,
  jet: 3,
  done: 2.6,
  cheering: FINALE_SECONDS,
  sad: 3,
};

/** How long it takes to go from one mood to the next. */
export const PASSAGE_SECONDS = 0.45;

const GATHER_SECONDS = 0.9;

/** The size for tricks, and the usual one. */
export const LARGE = { columns: 28, rows: 12 };
export const SMALL = { columns: 18, rows: 6 };
/** While it works: with room for what it works with, to the left of it. */
export const STAGE = {
  columns: SMALL.columns + PROP_COLUMNS,
  rows: SMALL.rows,
};

type Eyes = "open" | "wide" | "closed" | "happy" | "sad";

/** What it looks like at one moment. Angles are in radians. */
type Pose = {
  /** Height above its usual place; the head's radius is 1. */
  lift: number;
  /** Above 1 it is lower and wider. */
  squash: number;
  lean: number;
  /** How far it has turned around. */
  turn: number;
  gaze: [x: number, y: number];
  eyes: Eyes;
  /** How far the arms swing, and how fast. */
  sway: number;
  speed: number;
  /** From 0, hanging, to 1, straight up. */
  leftArm: number;
  rightArm: number;
  /** All arms, from hanging to stretched out. */
  spread: number;
  size: number;
  lamp: Rgb;
  /** Octopuses change their color with their mood. */
  tint: Rgb;
  /** How much of the tint there is, from 0 to 1. */
  tinted: number;
};

const LIGHT: Rgb = [84, 222, 172];
const MAIN: Rgb = [24, 192, 136];
const SHADE: Rgb = [12, 150, 108];
/** The arms, so that they stand out from the head. */
const ARM: Rgb = [18, 168, 120];
const STRAP: Rgb = [16, 62, 54];
const EYE: Rgb = [240, 255, 249];
const PUFF: Rgb = [170, 240, 215];
const DIM_LAMP: Rgb = [40, 110, 88];
const MINT: Rgb = [63, 217, 164];
const YELLOW: Rgb = [253, 224, 71];
const CORAL: Rgb = [255, 107, 94];
const PALE: Rgb = [160, 180, 186];
const WHITE: Rgb = [255, 255, 255];
const BALLS: Rgb[] = [YELLOW, CORAL, WHITE];
/** Clean when they are mixed with its own green. */
const PARTY: Rgb[] = [YELLOW, WHITE, [90, 190, 250]];

const ARM_STEPS = 16;
const SHADES = 32;
/** So that all eight arms can be seen from the front, evenly on both sides. */
const FIRST_ARM = TURN / 32;
/** The arms that can be raised: the outer ones. */
const RIGHT = 2;
const LEFT = 6;
/** Which arms take up work first: those that can be seen best. */
const BUSY_FIRST = [LEFT, RIGHT, 1, 5, 0, 4, 7, 3];

/** Closes the eyes for a moment, now and then twice. */
const blinks = (time: number): boolean => {
  const at = time % 4.4;
  return (at > 3.9 && at < 4.05) || (at > 4.2 && at < 4.32);
};

function poseIn({ mood, age, gaze = 0, detail }: Octopus, time: number): Pose {
  const pose: Pose = {
    lift: 0.05 + 0.07 * wave(time, 3.2),
    squash: 1 - 0.015 * wave(time, 3.2),
    lean: 0,
    turn: 0,
    gaze: [gaze, 0],
    eyes: blinks(time) ? "closed" : "open",
    sway: 0.4,
    speed: 0.35,
    leftArm: 0,
    rightArm: 0,
    spread: 0.3,
    size: 1,
    lamp: blend(DIM_LAMP, MINT, 0.5 + 0.5 * wave(time, 2.4)),
    tint: MINT,
    tinted: 0,
  };
  /** Goes up quickly, stays there, and comes back at the end. */
  const held = clamp(
    Math.min(easeOut(age * 3), ((LASTS[mood] ?? Infinity) - age) * 3),
  );
  const hop = (seconds: number, height: number) => {
    const up = Math.abs(Math.sin((time / seconds) * Math.PI));
    pose.lift = up * height;
    pose.squash = 1.1 - 0.16 * up;
  };
  const flash = (lamp: Rgb, seconds: number) =>
    blend(DIM_LAMP, lamp, 0.55 + 0.45 * wave(time, seconds));
  switch (mood) {
    case "starting":
      pose.size = between(0.4, 1, easeOut(age * 1.6));
      pose.turn = (1 - easeOut(age * 1.1)) * -TURN;
      hop(0.7, 0.2);
      break;
    case "idle": {
      const fish = fishAt(age);
      if (fish) {
        pose.gaze = [-0.9, (fish[1] - 2.8) * 0.8];
        pose.eyes = blinks(time) ? "closed" : "wide";
        // It says hello to the fish.
        pose.leftArm = 0.45 * bump(((age % 45) - 9) / 2.4);
        break;
      }
      // Stretches a bit now and then.
      const stretch = bump(((age % 15) - 4) / 1.8);
      pose.leftArm = pose.rightArm = 0.7 * stretch;
      pose.squash -= 0.06 * stretch;
      if (stretch > 0.3) pose.eyes = "happy";
      break;
    }
    case "asleep":
      return {
        ...pose,
        lift: -0.05,
        squash: 1.05,
        lean: 0,
        eyes: "closed",
        sway: 0.12,
        spread: 0.1,
        lamp: DIM_LAMP,
      };
    case "thinking":
      pose.gaze = [0.9 * wave(time, 4), -0.7];
      pose.turn = 0.3 * wave(time, 4);
      pose.rightArm = 0.55 + 0.08 * wave(time, 1.2);
      pose.lamp = flash(MINT, 0.9);
      break;
    case "reading": {
      // Along a line, and quickly back to the start of the next.
      const { line, along } = readingAt(age);
      pose.gaze = [between(-1, 0.2, ease(along * 1.2)), (line % 3) * 0.4 - 0.2];
      pose.eyes = "wide";
      pose.turn = pose.gaze[0] * 0.2;
      pose.lamp = MINT;
      break;
    }
    case "searching":
      // Its eyes follow the magnifying glass.
      pose.gaze = [-0.5 + 0.5 * wave(age, 2.6), 0.7 * wave(age, 3.9)];
      pose.eyes = "wide";
      pose.leftArm = 0.45 + 0.12 * wave(age, 3.9);
      pose.lean = -0.08;
      pose.lamp = flash(YELLOW, 1.3);
      break;
    case "editing":
      pose.gaze = [-0.9, 0.3];
      pose.leftArm = 0.45 + 0.1 * wave(time, 0.4);
      pose.lean = -0.06;
      pose.lamp = MINT;
      break;
    case "browsing":
      pose.gaze = [-0.8 + 0.3 * wave(time, 3.7), 0];
      pose.leftArm = 0.5 + 0.06 * wave(time, 2);
      pose.lamp = flash(MINT, 1.2);
      break;
    case "delegating":
      // Like a conductor.
      pose.gaze = [-0.8 + 0.2 * wave(time, 1.6), 0.4];
      pose.eyes = blinks(time) ? "closed" : "happy";
      pose.leftArm = 0.6 + 0.3 * wave(time, 1.1);
      pose.rightArm = 0.6 - 0.3 * wave(time, 1.1);
      pose.lean = 0.06 * wave(time, 1.1);
      break;
    case "using":
      pose.gaze = [-0.8, 0.2];
      pose.leftArm = 0.45 + 0.16 * wave(time, 0.8);
      pose.sway = 0.6;
      pose.lamp = flash(MINT, 0.8);
      break;
    case "writing":
      pose.gaze = [0.5 * wave(time, 2.2), 0.6];
      pose.sway = 0.7;
      pose.speed = 2.4;
      pose.leftArm = 0.2 + 0.16 * wave(time, 0.36);
      pose.rightArm = 0.2 - 0.16 * wave(time, 0.36);
      pose.lamp = MINT;
      break;
    case "running":
      pose.gaze = [-0.8, 0.2];
      if (detail?.outcome) {
        // Looks at what came out of it.
        if (detail.outcome === "good") break;
        pose.eyes = "wide";
        pose.tint = PALE;
        pose.tinted = 0.4;
        pose.lamp = flash(CORAL, 0.8);
        break;
      }
      pose.sway = 0.75;
      pose.speed = 1.4;
      pose.spread = 0.7;
      pose.lean = 0.12 * wave(time, 0.9);
      pose.lamp = flash(MINT, 0.45);
      hop(0.45, 0.14);
      break;
    case "asking":
    case "wave":
      pose.rightArm = held * (0.85 + 0.15 * wave(time, 0.55));
      pose.lean = 0.07 * wave(time, 1.1);
      pose.eyes = mood === "wave" ? "happy" : "wide";
      pose.lamp = mood === "wave" ? MINT : flash(YELLOW, 0.8);
      if (mood === "asking") {
        pose.tint = YELLOW;
        pose.tinted = 0.38 + 0.12 * wave(time, 1.4);
      }
      break;
    case "spin":
      pose.turn = easeOut(age / 2.4) * TURN * 3;
      pose.spread = 1 - easeOut(age / 2.4) * 0.7;
      pose.eyes = "happy";
      break;
    case "dance":
      pose.leftArm = held * clamp(0.5 + wave(time, 0.9));
      pose.rightArm = held * clamp(0.5 - wave(time, 0.9));
      pose.lean = 0.24 * wave(time, 0.9);
      pose.turn = 0.5 * wave(time, 1.8);
      pose.sway = 0.8;
      pose.speed = 1.1;
      pose.eyes = "happy";
      pose.lamp = BALLS[Math.floor(time / 0.45) % BALLS.length];
      hop(0.45, 0.18);
      break;
    case "juggle":
      pose.leftArm = held * (0.6 + 0.12 * wave(time, 0.6));
      pose.rightArm = held * (0.6 - 0.12 * wave(time, 0.6));
      pose.gaze = [wave(time, 1.2), -0.8];
      pose.lift = -0.1;
      break;
    case "jet": {
      // Crouches, shoots up, and floats back.
      const flight = clamp((age - 0.5) / 2.2);
      pose.lift = age < 0.5 ? -0.12 : 0.75 * Math.sin(flight * Math.PI);
      // Farther away, so that it stays in the picture.
      pose.size = 1 - 0.32 * Math.sin(flight * Math.PI);
      pose.squash = age < 0.5 ? 1.18 : 1 - 0.14 * Math.sin(flight * Math.PI);
      pose.spread = age < 0.5 ? 0.8 : flight < 0.5 ? -0.5 : 0.9;
      pose.eyes = "wide";
      pose.lamp = YELLOW;
      break;
    }
    case "cheering":
      pose.tint = PARTY[Math.floor(time / 0.5) % PARTY.length];
      pose.tinted = 0.4 * bump((time % 0.5) / 0.5) * held;
    // It moves as if it were done, which it is.
    case "done":
      pose.turn = easeOut(age / 1.3) * TURN;
      pose.leftArm = pose.rightArm = held;
      pose.eyes = "happy";
      pose.lamp = MINT;
      hop(0.65, 0.22);
      break;
    case "stopping":
      pose.eyes = "closed";
      pose.sway = 0.15;
      pose.lamp = YELLOW;
      break;
    case "sad":
      pose.eyes = "sad";
      pose.gaze = [0, 0.5];
      pose.lift = -0.05;
      pose.sway = 0.12;
      pose.spread = 0;
      pose.lamp = flash(CORAL, 1);
      pose.tint = PALE;
      pose.tinted = 0.5 * held;
      break;
  }
  return pose;
}

/** The angle that looks the same, but is closest to the front. */
const nearest = (angle: number): number =>
  angle - Math.round(angle / TURN) * TURN;

const MIXED = ["lift", "lean", "sway", "spread", "size", "tinted"] as const;
/** These go too far at first, as it is soft. */
const SWUNG = ["squash", "leftArm", "rightArm"] as const;

/** On the way from one mood to the next it is a mix of both. */
function poseOf(octopus: Octopus, time: number): Pose {
  const pose = poseIn(octopus, time);
  const { before, age, gaze } = octopus;
  if (!before || age >= PASSAGE_SECONDS) return pose;
  const from = poseIn({ ...before, gaze }, time);
  const part = ease(age / PASSAGE_SECONDS);
  for (const key of MIXED) pose[key] = between(from[key], pose[key], part);
  const swung = swing(age / PASSAGE_SECONDS);
  for (const key of SWUNG) pose[key] = between(from[key], pose[key], swung);
  return {
    ...pose,
    turn: between(nearest(from.turn), nearest(pose.turn), part),
    gaze: [
      between(from.gaze[0], pose.gaze[0], part),
      between(from.gaze[1], pose.gaze[1], part),
    ],
    eyes: part < 0.5 ? from.eyes : pose.eyes,
    lamp: blend(from.lamp, pose.lamp, part),
    tint: from.tinted > pose.tinted ? from.tint : pose.tint,
  };
}

/** In block characters, one line for each row. */
export const drawOctopus = (
  octopus: Octopus,
  time: number,
  size: Size,
  isFine = hasFineBlocks,
): string[] => paintOctopus(octopus, time, size, isFine, 1).lines();

/** As a real picture, for terminals that can show one. */
export const octopusPixels = (
  octopus: Octopus,
  time: number,
  size: Size,
): Pixels => paintOctopus(octopus, time, size, true, SMOOTH_DETAIL).pixels();

function paintOctopus(
  octopus: Octopus,
  time: number,
  size: Size,
  isFine: boolean,
  detail: number,
): Canvas {
  const { mood, age, busyArms = 0, helpers = 0 } = octopus;
  const pose = poseOf(octopus, time);
  const { turn, squash } = pose;
  const isSmall = size.rows < 10;
  const unit = size.rows * CELL.height * (isSmall ? 0.36 : 0.27) * pose.size;
  /** The small one is always at the right end, wherever the picture begins. */
  const center = size.columns - (isSmall ? SMALL : size).columns / 2;
  const middle = isSmall ? 0.36 : 0.44;
  const canvas = new Canvas(size, unit, middle, isFine, center, detail);
  const hasProp = isSmall && size.columns >= STAGE.columns;
  const { grip, gripBefore } = hasProp
    ? drawProp(canvas, octopus, time, helpers, size.columns - STAGE.columns)
    : {};
  if (mood === "cheering")
    drawFinale(canvas, size, center, age, octopus.word ?? "DONE");
  const skinOf = (paint: Rgb) =>
    pose.tinted > 0.01 ? blend(paint, pose.tint, pose.tinted) : paint;
  const skin = {
    light: skinOf(LIGHT),
    main: skinOf(MAIN),
    shade: skinOf(SHADE),
    arm: skinOf(ARM),
  };
  /** How firmly it holds what is next to it, and where. */
  const passed = octopus.before ? ease(age / PASSAGE_SECONDS) : 1;
  const hold = (grip ? passed : 0) + (gripBefore ? 1 - passed : 0);
  const hand = grip ?? gripBefore;
  const last = gripBefore ?? grip;
  const held =
    hand &&
    last &&
    canvas.placeOf(
      between(last[0], hand[0], passed) + size.columns - STAGE.columns,
      between(last[1], hand[1], passed),
    );
  // There is hardly any room above the small one.
  const lift = isSmall ? Math.min(pose.lift, 0.12) : pose.lift;
  const headX = pose.lean * 1.4;
  const headY = -lift;
  /** Its feet stay where they are, unless it jumps. */
  const ground = 1.62 - Math.max(lift - 0.12, 0);

  if (mood === "jet" && age > 0.5)
    for (let puff = 0; puff < 8; puff++) {
      const part = (time * 1.6 + puff / 8) % 1;
      const radius = 0.2 * (1 - part) * clamp((2 - age) * 2);
      const x = headX + 0.25 * Math.sin(puff * 2.4) * (1 + part * 2);
      canvas.ellipse(x, ground + 0.2 + part, radius, radius, PUFF);
    }

  const raisedOf = (index: number) =>
    index === RIGHT ? pose.rightArm : index === LEFT ? pose.leftArm : 0;

  const drawArm = (index: number) => {
    // Where it is attached turns with the head.
    const across = Math.sin(FIRST_ARM + index * (TURN / 8) + turn);
    const side = Math.sign(across);
    const far = Math.abs(across);
    const isOuter = far ** 8;
    const raised = raisedOf(index);
    // Both sides move alike.
    const swaying =
      pose.sway * Math.sin(time * pose.speed * TURN - far * 2.5) * 0.22;
    const reach =
      (0.9 * far + 0.42 * isOuter) * (0.88 + 0.28 * pose.spread) +
      swaying * far;
    const from = [headX + across * 0.72, headY + 0.45];
    const bend = [
      headX + side * between(reach * 0.95, 1.65, raised),
      between(ground - 0.45 + 0.1 * isOuter, headY + 0.75, raised),
    ];
    const to = [
      between(
        side * (reach + 0.04 + 0.16 * isOuter),
        headX + side * 1.42,
        raised,
      ),
      between(
        ground - 0.42 * isOuter - 0.12 * Math.abs(swaying),
        headY - 0.62,
        raised,
      ),
    ];
    if (index === LEFT && held) {
      to[0] = between(to[0], held[0], hold);
      to[1] = between(to[1], held[1], hold);
      bend[0] = between(bend[0], (from[0] + held[0]) / 2, hold);
      bend[1] = between(bend[1], Math.max(from[1], held[1]) + 0.25, hold);
    }
    const at = (part: number, axis: 0 | 1) =>
      (1 - part) ** 2 * from[axis] +
      2 * part * (1 - part) * bend[axis] +
      part ** 2 * to[axis];
    // Closer together in a real picture, or a long arm looks like beads.
    const steps = canvas.isSmooth ? ARM_STEPS * 4 : ARM_STEPS;
    for (let step = 0; step <= steps; step++) {
      const part = step / steps;
      const radius = between(0.14, between(0.09, 0.12, raised), part);
      canvas.ellipse(at(part, 0), at(part, 1), radius, radius, skin.arm);
    }
    if (BUSY_FIRST.indexOf(index) < busyArms) {
      const radius = 0.15 + 0.03 * wave(time + index, 0.7);
      canvas.ellipse(to[0], to[1], radius, radius, YELLOW);
    }
  };
  for (let index = 0; index < 8; index++) drawArm(index);

  // Lit from above. A few steps are enough, and look clean.
  // A real picture has room for every shade between them.
  const shades = canvas.isSmooth
    ? Array.from({ length: SHADES }, (_, index) => {
        const at = (index / (SHADES - 1)) * 2 - 1;
        return at < 0
          ? blend(skin.main, skin.light, ease(-at))
          : blend(skin.main, skin.shade, ease(at));
      })
    : undefined;
  canvas.ellipse(headX, headY, squash, 0.88 / squash, (_, dy) =>
    shades
      ? shades[Math.round(((dy + 1) / 2) * (SHADES - 1))]
      : dy < -0.62
        ? skin.light
        : dy < 0.6 || isSmall
          ? skin.main
          : skin.shade,
  );

  // Nothing of the face can be seen from behind.
  const narrow = Math.cos(turn);
  if (narrow > 0.15) drawFace(canvas, pose, headX, headY, isSmall, skin.main);

  if (mood === "juggle")
    BALLS.forEach((ball, index) => {
      const part = (time / 1.2 + index / BALLS.length) % 1;
      const x = headX + Math.cos(part * TURN) * 1.35;
      const y = headY - 0.85 - Math.sin(part * TURN) * 0.5;
      canvas.ellipse(x, y, 0.16, 0.16, ball);
    });
  // The sparks come and go with the mood.
  const fading = clamp(Math.min(age, (LASTS[mood] ?? Infinity) - age) * 3);
  if (
    mood === "done" ||
    mood === "cheering" ||
    mood === "spin" ||
    mood === "dance"
  )
    for (let spark = 0; spark < 6; spark++) {
      const glow = Math.sin(((time * 1.1 + spark * 0.37) % 1) * Math.PI);
      const radius = (isSmall ? 0.1 : 0.13) * glow * fading;
      const angle = spark * 0.62 + 0.02;
      const x = Math.cos(angle) * (isSmall ? 1.9 : 1.75);
      const y = -0.2 - Math.sin(angle) * (isSmall ? 0.8 : 1.15);
      canvas.ellipse(x, y, radius * 1.5, radius * 0.7, YELLOW);
      canvas.ellipse(x, y, radius * 0.7, radius * 1.5, YELLOW);
    }
  return mood === "starting" ? gathered(canvas, age) : canvas;
}

/** At the start all of its dots come flying from everywhere. */
function gathered(canvas: Canvas, age: number): Canvas {
  if (age >= GATHER_SECONDS) return canvas;
  const spots = canvas.spots();
  canvas.clear();
  spots.forEach(({ column, row, paint }, index) => {
    const late = chance(index, 1) * 0.45;
    const part = easeOut((age / GATHER_SECONDS - late) / (1 - late));
    const angle = chance(index, 2) * TURN + (1 - part) * 2;
    const away = (1 - part) * (12 + chance(index, 3) * 16);
    canvas.plot({
      column: column + Math.cos(angle) * away,
      row: row + Math.sin(angle) * away * 0.6,
      paint,
    });
  });
  return canvas;
}

/**
 * The small face where a character has four dots. As it also has two colors
 * only, everything is placed so that no more are needed, and so stays clean.
 */
function drawSmallFace(
  canvas: Canvas,
  { gaze, eyes }: Pose,
  faceX: number,
  eyeY: number,
): void {
  const [middle, eyeRow] = canvas.cellOf(faceX, eyeY);
  const center = Math.round(middle);
  const row = Math.round(eyeRow - 0.5);
  for (const left of [center - 3, center + 1]) {
    if (eyes === "closed") canvas.box(left, row + 0.5, 2, 0.5, PUPIL);
    else if (eyes === "happy") {
      canvas.box(left + 0.5, row, 1, 0.5, PUPIL);
      canvas.box(left, row + 0.5, 0.5, 0.5, PUPIL);
      canvas.box(left + 1.5, row + 0.5, 0.5, 0.5, PUPIL);
    } else {
      const isWide = eyes === "wide";
      const looksDown = gaze[1] > 0.25 && eyes === "open";
      const top = isWide || looksDown ? row - 0.5 : row;
      const height = isWide ? 2 : eyes === "sad" ? 1 : 1.5;
      canvas.box(left, top, 2, height, EYE);
      const pupil = left + 0.5 + clamp(Math.round(gaze[0]), -1) * 0.5;
      const isLow = eyes === "sad";
      canvas.box(pupil, isLow ? row + 0.5 : row, 1, isLow ? 0.5 : 1, PUPIL);
    }
  }
  const mouth = row + 1.5;
  if (eyes === "wide")
    return canvas.box(center - 0.5, mouth + 0.5, 1, 0.5, PUPIL);
  const isSad = eyes === "sad";
  canvas.box(center - 0.5, isSad ? mouth : mouth + 0.5, 1, 0.5, PUPIL);
  for (const corner of [center - 1, center + 0.5])
    canvas.box(corner, isSad ? mouth + 0.5 : mouth, 0.5, 0.5, PUPIL);
}

/** Two big eyes, a mouth, and the harness below them. */
function drawFace(
  canvas: Canvas,
  pose: Pose,
  headX: number,
  headY: number,
  isSmall: boolean,
  lid: Rgb,
): void {
  const { turn, gaze, eyes, lamp } = pose;
  const narrow = Math.cos(turn);
  const faceX = headX + Math.sin(turn) * 0.7;
  /** A line that is bent downwards in the middle, or upwards. */
  const curve = (x: number, y: number, reach: number, bend: number) => {
    const thick = isSmall ? 0.085 : 0.06;
    for (let part = -1; part <= 1; part += 0.125)
      canvas.ellipse(
        x + part * reach * narrow,
        y + (1 - part * part) * bend,
        thick * narrow,
        thick,
        PUPIL,
      );
  };
  const eyeY = headY - 0.12;
  if (isSmall && !canvas.isFine && narrow > 0.85)
    return drawSmallFace(canvas, pose, faceX, eyeY);
  for (const side of [-1, 1]) {
    const x = faceX + side * 0.42 * narrow;
    if (eyes === "closed") curve(x, eyeY, 0.2, 0.08);
    else if (eyes === "happy") curve(x, eyeY + 0.08, 0.2, -0.24);
    else {
      const isWide = eyes === "wide";
      canvas.ellipse(
        x,
        eyeY,
        (isWide ? 0.31 : 0.28) * narrow,
        isWide ? 0.38 : 0.34,
        EYE,
      );
      const pupilX = x + gaze[0] * 0.11 * narrow;
      const pupilY = eyeY + gaze[1] * 0.12 + 0.02;
      if (isSmall && canvas.isFine && !canvas.isSmooth)
        canvas.square(pupilX, pupilY, PUPIL);
      else {
        canvas.ellipse(pupilX, pupilY, 0.15 * narrow, 0.2, PUPIL);
        if (!isSmall || canvas.isSmooth)
          canvas.ellipse(pupilX - 0.05, pupilY - 0.08, 0.055, 0.055, EYE);
      }
      // Heavy lids.
      if (eyes === "sad")
        canvas.ellipse(x, eyeY - 0.34, 0.34 * narrow, 0.24, lid);
    }
  }
  const mouthY = headY + 0.4;
  if (eyes === "sad") curve(faceX, mouthY + 0.06, 0.15, -0.08);
  else if (eyes === "wide")
    canvas.ellipse(faceX, mouthY, 0.09 * narrow, 0.09, PUPIL);
  else curve(faceX, mouthY - 0.02, 0.17, 0.09);

  // Too fine for the block characters of the small one.
  if (isSmall && !canvas.isSmooth) return;
  // The harness goes around the head, with the lamp in front.
  const reach = 0.7;
  for (let part = -1; part <= 1; part += 0.05)
    canvas.ellipse(
      headX + part * reach,
      headY + 0.62 + (1 - part * part) * 0.1,
      0.05,
      0.06,
      STRAP,
    );
  canvas.ellipse(faceX, headY + 0.72, 0.13 * narrow, 0.12, lamp);
}

const FACES: Partial<Record<Mood, string>> = {
  reading: "o-o",
  searching: "o_o",
  editing: "•_-",
  browsing: "@_@",
  delegating: "^o^",
  asking: "o_o",
  sad: "._.",
  wave: "^_^",
  spin: "^_^",
  dance: "^_^",
  juggle: "°o°",
  jet: "o_o",
  done: "^_^",
  cheering: "^o^",
};

/** On a single line, for small windows and terminals with few colors. */
export function octopusFace({ mood }: Octopus, time: number): string {
  if (mood === "asleep") return "~[-_-]~";
  const eyes = blinks(time) ? "-_-" : (FACES[mood] ?? "•_•");
  return Math.floor(time * 4) % 2 === 0 ? `~[${eyes}]-` : `-[${eyes}]~`;
}
