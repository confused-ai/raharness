/** How things move, and colors that go from one to the other. */

import type { Rgb } from "./style";

export const TURN = Math.PI * 2;

export const clamp = (value: number, low = 0, high = 1): number =>
  Math.min(Math.max(value, low), high);
export const between = (from: number, to: number, part: number): number =>
  from + (to - from) * part;
/** Terminals only know whole numbers. */
export const blend = (from: Rgb, to: Rgb, part: number): Rgb => [
  Math.round(between(from[0], to[0], part)),
  Math.round(between(from[1], to[1], part)),
  Math.round(between(from[2], to[2], part)),
];
/** Starts and ends gently. */
export const ease = (part: number): number => {
  const at = clamp(part);
  return at * at * (3 - 2 * at);
};
/** Starts fast and settles gently. */
export const easeOut = (part: number): number => 1 - (1 - clamp(part)) ** 4;
/** Goes a bit too far and swings back, as something soft does. */
export const swing = (part: number): number => {
  const left = clamp(part) - 1;
  return 1 + 2.4 * left ** 3 + 1.4 * left ** 2;
};
/** Up and down again, within a part of the time. */
export const bump = (part: number): number => Math.sin(clamp(part) * Math.PI);
export const wave = (time: number, seconds: number): number =>
  Math.sin((time / seconds) * TURN);
/** To the nearest half of a character, where edges are straight. */
export const half = (value: number): number => Math.round(value * 2) / 2;
/** The same for a piece in every frame, but different between pieces. */
export const chance = (piece: number, what: number): number => {
  const value = Math.sin(piece * 127.1 + what * 311.7) * 43758.5453;
  return value - Math.floor(value);
};
