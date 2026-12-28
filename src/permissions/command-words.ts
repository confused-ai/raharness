import { basename } from "node:path";

/** A shell command, taken apart far enough to compare it with a rule. */
export type ParsedCommand = {
  /** The words of every program that it starts, as far as that can be seen. */
  programs: string[][];
  /**
   * It starts one program with these words and nothing else: no other command,
   * no redirect, and nothing that the shell still has to fill in.
   */
  isPlain: boolean;
};

const ESCAPED_IN_QUOTES = '$`"\\\n';

/**
 * Reads one command after the other into `parsed`, up to `closing` or the end.
 * Returns where it stopped.
 */
function parse(
  text: string,
  start: number,
  parsed: ParsedCommand,
  closing?: ")",
): number {
  let words: string[] = [];
  let word: string | undefined;
  let quote: string | undefined;
  /** The next word names a file to read from or write to. */
  let isTarget = false;

  const add = (part: string): void => void (word = (word ?? "") + part);
  const endWord = (): void => {
    if (word === undefined) return;
    if (isTarget) isTarget = false;
    else words.push(word);
    word = undefined;
  };
  const endProgram = (): void => {
    endWord();
    isTarget = false;
    if (words.length > 0) parsed.programs.push(words);
    words = [];
  };

  let index = start;
  for (; index < text.length; index++) {
    const char = text[index];
    const next = text[index + 1] ?? "";
    if (quote === "'") {
      if (char === quote) quote = undefined;
      else add(char);
    } else if (char === "\\") {
      index++;
      if (next === "") parsed.isPlain = false;
      else if (next !== "\n")
        add(quote && !ESCAPED_IN_QUOTES.includes(next) ? char + next : next);
    } else if (char === "`") {
      parsed.isPlain = false;
      const [inner] = /^(?:[^`\\]|\\.)*/s.exec(text.slice(index + 1)) ?? [""];
      parse(inner.replaceAll("\\`", "`"), 0, parsed);
      index += inner.length + 1;
      add("");
    } else if (char === "$") {
      parsed.isPlain = false;
      if (next === "(") index = parse(text, index + 2, parsed, ")");
      add(next === "(" ? "" : char);
    } else if (quote) {
      if (char === quote) quote = undefined;
      else add(char);
    } else if (char === "'" || char === '"') {
      quote = char;
      add("");
    } else if (char === " " || char === "\t") {
      endWord();
    } else if (char === "#" && word === undefined) {
      parsed.isPlain = false;
      const end = text.indexOf("\n", index);
      index = (end < 0 ? text.length : end) - 1;
    } else if (char === "<" || char === ">") {
      parsed.isPlain = false;
      // The number of a stream, as in 2>&1.
      if (word && /^\d+$/.test(word)) word = undefined;
      endWord();
      while (/[<>&|]/.test(text[index + 1] ?? "")) index++;
      isTarget = true;
    } else if (";|&()\n".includes(char)) {
      endProgram();
      if (char === closing) return index;
      parsed.isPlain = false;
    } else add(char);
  }
  if (quote || closing) parsed.isPlain = false;
  endProgram();
  return index;
}

export function parseCommand(command: string): ParsedCommand {
  const parsed: ParsedCommand = { programs: [], isPlain: true };
  parse(command.trim(), 0, parsed);
  parsed.isPlain &&= parsed.programs.length === 1;
  return parsed;
}

/** Whether a command is one program that begins with exactly these words. */
export function isPlainlyStarting(command: string, wanted: string[]): boolean {
  const { programs, isPlain } = parseCommand(command);
  return isPlain && wanted.every((word, at) => programs[0][at] === word);
}

/** These start the program that is named somewhere after them. */
const STARTERS = new Set(
  "sudo doas env command builtin exec nohup time timeout nice xargs find eval if then else elif while until do ! {".split(
    " ",
  ),
);
/** These run a text as a command. */
const SHELLS = new Set("sh bash zsh dash ksh eval".split(" "));

// The case of a program's name makes no difference on macOS.
const programName = (word: string): string => basename(word).toLowerCase();

/** Options, and the word after an option, may stand between the wanted words. */
function runs(words: string[], wanted: string[]): boolean {
  if (programName(words[0]) !== programName(wanted[0])) return false;
  /** How many of the wanted words can have been seen so far. */
  let seen = new Set([1]);
  for (let at = 1; at < words.length; at++) {
    if (seen.size === 0 || seen.has(wanted.length)) break;
    const canSkip = words[at].startsWith("-") || words[at - 1].startsWith("-");
    const now = new Set<number>();
    for (const count of seen) {
      if (words[at] === wanted[count]) now.add(count + 1);
      if (canSkip) now.add(count);
    }
    seen = now;
  }
  return seen.has(wanted.length);
}

/**
 * Whether any part of a command seems to run a program with these words. Finds
 * the usual ways to write that. It cannot find all of them, for example in a
 * script: the sandbox decides what a command can really do.
 */
export function seemsToRun(command: string, wanted: string[]): boolean {
  return parseCommand(command).programs.some((words) => {
    const first = words.findIndex((word) => !/^\w+=/.test(word));
    if (first < 0) return false;
    const program = words.slice(first);
    const name = programName(program[0]);
    if (runs(program, wanted)) return true;
    if (STARTERS.has(name) || SHELLS.has(name))
      return program.some(
        (word, at) =>
          at > 0 &&
          (runs(program.slice(at), wanted) ||
            // Such as the text in: bash -c "git push"
            (/\s/.test(word) && seemsToRun(word, wanted))),
      );
    return false;
  });
}
