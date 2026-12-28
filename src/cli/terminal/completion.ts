import type { Command } from "../commands";
import { draftOf, type Draft } from "./editor";

export type MenuItem = {
  label: string;
  description: string;
  /** The input when this item is chosen. */
  draft: Draft;
  /** Whether Enter also sends it. */
  sends: boolean;
};

const MAX_FILES_SHOWN = 50;
const MAX_MESSAGES_FOUND = 50;

/** The path that is being typed after an @, if the cursor is at the end of one. */
const FILE_REFERENCE = /(?:^|\s)@(\S*)$/;

export const typedFile = ({ text, cursor }: Draft): string | undefined =>
  FILE_REFERENCE.exec(text.slice(0, cursor))?.[1];

/** The # that starts to name a part of what is being made. */
const PART_REFERENCE = /(?:^|\s)#([^\s#\d]*)$/;

/** Those that start with the text first, then those that contain it. */
function matching<T>(
  items: T[],
  text: string,
  textOf: (item: T) => string,
): T[] {
  const wanted = text.toLowerCase();
  const found = items.map((item) => textOf(item).toLowerCase().indexOf(wanted));
  return [
    ...items.filter((_, index) => found[index] === 0),
    ...items.filter((_, index) => found[index] > 0),
  ];
}

const hasInOrder = (path: string, letters: string): boolean => {
  let at = 0;
  for (const letter of path) if (letter === letters[at]) at++;
  return at === letters.length;
};

/** Best first: a match in the file's name, in its path, then letters in order. */
export function matchingFiles(files: string[], typed: string): string[] {
  const wanted = typed.toLowerCase();
  const ranks: string[][] = [[], [], [], []];
  for (const file of files) {
    const path = file.toLowerCase();
    const inName = path.indexOf(wanted, path.lastIndexOf("/") + 1);
    if (path.startsWith(wanted, path.lastIndexOf("/") + 1)) ranks[0].push(file);
    else if (inName >= 0) ranks[1].push(file);
    else if (path.includes(wanted)) ranks[2].push(file);
    else if (hasInOrder(path, wanted)) ranks[3].push(file);
  }
  return ranks.flat().slice(0, MAX_FILES_SHOWN);
}

/** The argument can be left out, and there is nothing to choose from. */
const isComplete = ({ argument, choices }: Command): boolean =>
  argument!.startsWith("[") && !choices?.("").length;

function commandItems(commands: Command[], typed: string): MenuItem[] {
  return matching(commands, typed, ({ name }) => name).map((command) => {
    const { name, argument, description } = command;
    const sends =
      !argument || (name === typed.toLowerCase() && isComplete(command));
    return {
      label: argument ? `${name} ${argument}` : name,
      description,
      draft: draftOf(sends ? name : `${name} `),
      sends,
    };
  });
}

function choiceItems(command: Command, typed: string): MenuItem[] {
  const choices = command.choices?.(typed) ?? [];
  const exact = choices.filter(({ value }) => value === typed);
  const others = choices.filter(({ value }) => value !== typed);
  return [
    ...exact,
    ...matching(
      others,
      typed,
      ({ value, description }) => `${value} ${description}`,
    ),
  ].map(({ value, label = value, description, continues }) => ({
    label,
    description,
    draft: draftOf(`${command.name} ${value}${continues ? " " : ""}`),
    sends: !continues && (!command.careful || typed === value),
  }));
}

/** Earlier messages with all the typed words, the latest first. */
export function historyItems(history: string[], typed: string): MenuItem[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const found = new Set<string>();
  for (const text of history.toReversed()) {
    const message = text.toLowerCase();
    if (words.every((word) => message.includes(word))) found.add(text);
    if (found.size >= MAX_MESSAGES_FOUND) break;
  }
  return [...found].map((text) => ({
    label: text,
    description: "",
    draft: draftOf(text),
    sends: false,
  }));
}

const COMMAND = /^(\/\S+) +(?=.*$)/;

/** The command whose argument is being typed. */
export const typedCommand = (
  { text }: Draft,
  commands: Command[],
): Command | undefined => {
  const name = COMMAND.exec(text)?.[1].toLowerCase();
  return commands.find((command) => command.name === name);
};

function partItems(
  { text, cursor }: Draft,
  parts: string[],
  typed: string,
): MenuItem[] {
  const start = cursor - typed.length;
  const numbered = parts.map((name, at) => ({ name, number: at + 1 }));
  return matching(numbered, typed, ({ name }) => name).map(
    ({ name, number }) => ({
      label: `#${number}  ${name}`,
      description: "",
      draft: {
        text: `${text.slice(0, start)}${number} ${text.slice(cursor)}`,
        cursor: start + String(number).length + 1,
      },
      sends: false,
    }),
  );
}

/** What the menu offers for the current input. */
export function menuItems(
  draft: Draft,
  commands: Command[],
  files: string[],
  /** The names of the parts of what is being made. */
  parts: string[] = [],
): MenuItem[] {
  const { text, cursor } = draft;
  const part = PART_REFERENCE.exec(text.slice(0, cursor))?.[1];
  if (part !== undefined && parts.length > 0)
    return partItems(draft, parts, part);
  const file = typedFile(draft);
  if (file !== undefined) {
    const start = cursor - file.length;
    return matchingFiles(files, file).map((path) => ({
      label: path,
      description: "",
      draft: {
        text: `${text.slice(0, start)}${path} ${text.slice(cursor)}`,
        cursor: start + path.length + 1,
      },
      sends: false,
    }));
  }
  if (cursor !== text.length) return [];
  if (/^\/\S*$/.test(text)) return commandItems(commands, text);
  const command = typedCommand(draft, commands);
  return command ? choiceItems(command, text.replace(COMMAND, "")) : [];
}
