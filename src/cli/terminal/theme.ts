import {
  CELL_ANSWER,
  CELL_QUESTION,
  GRAPHICS_ANSWER,
  GRAPHICS_QUESTION,
} from "./graphics";
import {
  color,
  drawsSymbols,
  terminal,
  useBackground,
  type Rgb,
} from "./style";

type Paint = (text: string) => string;

/**
 * Backgrounds that are close to the terminal's own. They come with a color for
 * the text: the terminal's may change, for example when it gets dark outside.
 */
export type Tints = {
  user: Paint;
  added: Paint;
  addedWord: Paint;
  removed: Paint;
  removedWord: Paint;
};

/** Without tints, as long as the terminal's background is not known. */
export const theme: { tints?: Tints } = {};

const GREEN: Rgb = [18, 185, 129];
const RED: Rgb = [218, 54, 51];
const LIGHT_TEXT: Rgb = [236, 240, 238];
const DARK_TEXT: Rgb = [28, 32, 30];

/** How long a slow connection may take to answer. */
const ANSWER_MS = 1_000;
/**
 * Asks for the background, then for the kind of terminal. Every terminal knows
 * the second question, so its answer means that the first has no other.
 */
const QUESTIONS = "\u001b]11;?\u001b\\\u001b[c";
/**
 * Only asked of terminals that are known to stay quiet if they do not know it,
 * and not through tmux, which would not pass the pictures on.
 */
const asksForGraphics = (env: Record<string, string | undefined>): boolean =>
  drawsSymbols(env) && !env.TMUX;
const BACKGROUND =
  /\u001b\]11;rgba?:([\da-f]+)\/([\da-f]+)\/([\da-f]+)[^\u0007\u001b]*(?:\u0007|\u001b\\)/i;
const KIND_OF_TERMINAL = /\u001b\[\?[\d;]*c/;

const mix = (from: Rgb, to: Rgb, amount: number): Paint => {
  const [red, green, blue] = from.map((part, index) =>
    Math.round(part + (to[index] - part) * amount),
  );
  const text = isDarkColor(from) ? LIGHT_TEXT : DARK_TEXT;
  return color.bgRgb(red, green, blue).rgb(...text);
};

const isDarkColor = ([red, green, blue]: Rgb): boolean =>
  0.3 * red + 0.6 * green + 0.1 * blue < 128;

export function tintsFor(background: Rgb): Tints {
  const isDark = isDarkColor(background);
  const [line, word] = isDark ? [0.22, 0.5] : [0.16, 0.38];
  return {
    user: mix(background, GREEN, isDark ? 0.18 : 0.12),
    added: mix(background, GREEN, line),
    addedWord: mix(background, GREEN, word),
    removed: mix(background, RED, line),
    removedWord: mix(background, RED, word),
  };
}

/** The background in a terminal's answer. Each part has one to four digits. */
export function backgroundIn(answer: string): Rgb | undefined {
  const parts = BACKGROUND.exec(answer)?.slice(1);
  return parts?.map((part) =>
    Math.round((parseInt(part, 16) / (16 ** part.length - 1)) * 255),
  ) as Rgb | undefined;
}

/** Needs raw mode, and to be done before anything else reads the keyboard. */
export async function detectTheme(): Promise<void> {
  if (color.level < 2) return;
  const { stdin, stdout } = process;
  const received = await new Promise<string>((resolve) => {
    const chunks: Buffer[] = [];
    const text = () => Buffer.concat(chunks).toString();
    const finish = () => {
      clearTimeout(timer);
      stdin.off("readable", read);
      resolve(text());
    };
    // Reads the way Ink does: after "data" events, Bun would not go on for Ink.
    const read = () => {
      let chunk: Buffer | null;
      while ((chunk = stdin.read()) !== null) chunks.push(chunk);
      if (KIND_OF_TERMINAL.test(text())) finish();
    };
    const timer = setTimeout(finish, ANSWER_MS);
    stdin.on("readable", read);
    const graphics = asksForGraphics(Bun.env)
      ? GRAPHICS_QUESTION + CELL_QUESTION
      : "";
    stdout.write(graphics + QUESTIONS);
  });
  terminal.hasGraphics = GRAPHICS_ANSWER.test(received);
  const [, height, width] = CELL_ANSWER.exec(received) ?? [];
  if (Number(height) > 0 && Number(width) > 0)
    terminal.cell = { width: Number(width), height: Number(height) };
  const background = backgroundIn(received);
  if (background) {
    theme.tints = tintsFor(background);
    useBackground(background, isDarkColor(background));
  }
  // Whatever the user has typed meanwhile.
  const typed = received
    .replace(GRAPHICS_ANSWER, "")
    .replace(CELL_ANSWER, "")
    .replace(BACKGROUND, "")
    .replace(KIND_OF_TERMINAL, "");
  if (typed) stdin.unshift(Buffer.from(typed));
}
