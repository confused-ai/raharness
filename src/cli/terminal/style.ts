import chalk, { Chalk } from "chalk";

/** With NO_COLOR set, text is still bold, dim or inverse, but never colored. */
export const color = Bun.env.NO_COLOR ? new Chalk({ level: 0 }) : chalk;

export type Rgb = [red: number, green: number, blue: number];
type Paint = (text: string) => string;

/** The greens of the brand, which have to stay readable on the background. */
const GREENS: Record<"dark" | "light" | "unknown", Rgb> = {
  dark: [63, 217, 164],
  light: [4, 120, 87],
  unknown: [30, 158, 115],
};
let green = GREENS.unknown;

/** What the terminal has told about itself. */
export const terminal: {
  background?: Rgb;
  hasGraphics?: boolean;
  /** The size of a character in pixels. */
  cell?: { width: number; height: number };
} = {};

export function useBackground(background: Rgb, isDark: boolean): void {
  terminal.background = background;
  green = isDark ? GREENS.dark : GREENS.light;
}

/** With 16 colors only, the terminal's own theme decides what they look like. */
const accent: Paint = (text) =>
  color.level < 2 ? color.green(text) : color.rgb(...green)(text);

export const style = {
  accent,
  dim: chalk.dim,
  good: accent,
  bad: color.red,
  warning: color.yellow,
  special: color.magenta,
  calm: color.cyan,
  strong: chalk.bold,
};

/** Text on a badge, and the badge. Readable on every background. */
const BADGES = {
  look: [
    [190, 245, 224],
    [14, 92, 70],
  ],
  change: [
    [255, 226, 163],
    [110, 72, 10],
  ],
  run: [
    [190, 220, 255],
    [30, 72, 120],
  ],
  other: [
    [226, 208, 255],
    [82, 56, 120],
  ],
} satisfies Record<string, [text: Rgb, badge: Rgb]>;
export type BadgeKind = keyof typeof BADGES;

/** Half circles. Many fonts lack them, but some terminals draw them anyway. */
const ROUND_ENDS = ["\ue0b6", "\ue0b4"];

export function hasRoundBadges(env: Record<string, string | undefined>) {
  const wanted = env.BADGES?.trim().toLowerCase();
  if (wanted === "round" || wanted === "square") return wanted === "round";
  return drawsSymbols(env);
}

/** These terminals draw such characters themselves, whatever the font has. */
export const drawsSymbols = (
  env: Record<string, string | undefined>,
): boolean =>
  /^(?:vscode|ghostty|wezterm)$/i.test(env.TERM_PROGRAM ?? "") ||
  env.TERM === "xterm-kitty";

/** Whether the octopus can use characters that many fonts lack. */
export const hasFineBlocks =
  drawsSymbols(Bun.env) && Bun.env.MASCOT?.trim().toLowerCase() !== "simple";

const isRound = hasRoundBadges(Bun.env);

/** A short word that stands out. Without enough colors it is only bold. */
export function badge(text: string, kind: BadgeKind, round = isRound): string {
  if (color.level < 2) return chalk.bold(text);
  const [front, back] = BADGES[kind];
  const label = color.bgRgb(...back).rgb(...front).bold;
  if (!round) return label(` ${text} `);
  const [left, right] = ROUND_ENDS.map((end) => color.rgb(...back)(end));
  return left + label(text) + right;
}

/** Without colors and the ends of badges. */
export const plainText = (text: string): string =>
  Bun.stripANSI(text).replace(/[\ue0b4\ue0b6]/g, "");

/** A light that moves over the text; `part` goes from 0 to 1. */
export function shine(text: string, part: number, reach = 3): string {
  if (color.level < 2) return accent(text);
  const letters = [...text];
  const at = part * (letters.length + reach * 2) - reach;
  const first = Math.min(Math.max(Math.ceil(at - reach), 0), letters.length);
  const end = Math.max(Math.min(Math.floor(at + reach) + 1, letters.length), 0);
  // Towards white on a dark background, towards mint on a light one.
  const brightest = green === GREENS.dark ? 255 : 190;
  const lit = letters.slice(first, end).map((letter, index) => {
    const near = 1 - Math.abs(first + index - at) / reach;
    const [red, middle, blue] = green.map((value) =>
      Math.round(value + (brightest - value) * near),
    );
    return color.rgb(red, middle, blue)(letter);
  });
  return (
    accent(letters.slice(0, first).join("")) +
    lit.join("") +
    accent(letters.slice(Math.max(first, end)).join(""))
  );
}

export const tabsAsSpaces = (text: string): string =>
  text.replaceAll("\t", "    ");

/** Breaks lines between words. */
export const wrapWords = (text: string, width: number): string =>
  Bun.wrapAnsi(tabsAsSpaces(text), Math.max(width, 1), { hard: true });

/** Breaks lines anywhere and keeps all spaces, for code and output. */
export const wrapExactly = (text: string, width: number): string =>
  Bun.wrapAnsi(tabsAsSpaces(text), Math.max(width, 1), {
    hard: true,
    wordWrap: false,
    trim: false,
  });

/** Puts `first` before the first line, and as many spaces before the others. */
export function hang(first: string, text: string): string {
  const rest = " ".repeat(Bun.stringWidth(first));
  return text
    .split("\n")
    .map((line, index) => (index === 0 ? first : line && rest) + line)
    .join("\n");
}

/** Cuts a single line to a width. */
export function truncate(text: string, width: number): string {
  if (Bun.stringWidth(text) <= width) return text;
  return width < 1 ? "" : `${Bun.sliceAnsi(text, 0, width - 1)}…`;
}

/** Adds spaces up to a width. */
export const fill = (text: string, width: number): string =>
  text + " ".repeat(Math.max(width - Bun.stringWidth(text), 0));
