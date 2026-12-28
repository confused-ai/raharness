import { printable, showHidden, withoutControls } from "../../printable";
import type { ToolResultBlock, ToolUseBlock } from "../../types";
import { splitNote } from "../../agent/harness-note";
import { DECLINED } from "../../agent/tool-calls";
import { reusedFrom } from "../../knowledge/reuse-note";
import { formatChange, plannedChange } from "./diff";
import {
  badge,
  plainText,
  style,
  truncate,
  wrapExactly,
  type BadgeKind,
} from "./style";

const MAX_TARGET_CHARS = 200;
const MAX_DESCRIPTION_CHARS = 60;
/** Most actions are this long, so that what they act on lines up. */
const ACTION_WIDTH = 6;
/** Lines of a result that are shown at once; Ctrl-O shows the rest. */
const RESULT_LINES = 5;

type Call = Pick<ToolUseBlock, "name" | "input">;
type Input = Record<string, unknown>;

const inputOf = ({ input }: Call): Input =>
  typeof input === "object" && input !== null ? (input as Input) : {};

const CHANGES_FILE = new Set(["write_file", "edit_file", "create_document"]);

export const changesFile = ({ name }: Call): boolean => CHANGES_FILE.has(name);

/** Calls that only look at files are shown together. */
export const explores = ({ name }: Call): boolean =>
  ["read_file", "search_files", "code_map"].includes(name);

const LOOKS_OUTSIDE = new Set(["fetch_url", "web_search", "use_browser"]);

/** Their results begin with how the command ended, and then its output. */
const SHOWS_COMMAND = new Set(["run_command", "check_command"]);
const COMMAND_FAILED = /^(timed out|exit code: (?!0\b))/;

/** What the user wants to know about, also when a helper does it. */
export const changesSomething = (call: Call): boolean =>
  changesFile(call) || call.name === "run_command";

/** What a call does, how that is called while it runs, and on what. */
const TITLES: Record<
  string,
  (input: Input) => [action: string, doing: string, target: unknown]
> = {
  read_file: ({ path, offset }) => [
    "Read",
    "Reading",
    offset ? `${path}, from line ${offset}` : path,
  ],
  search_files: ({ pattern, path }) => [
    "Search",
    "Searching for",
    path ? `${pattern} in ${path}` : pattern,
  ],
  code_map: ({ path, focus }) => [
    "Map",
    "Mapping the code of",
    `${path ?? "this folder"}${focus ? `, for ${focus}` : ""}`,
  ],
  write_file: ({ path }) => ["Write", "Writing", path],
  edit_file: ({ path }) => ["Edit", "Editing", path],
  create_document: ({ path }) => ["Create", "Creating", path],
  run_command: ({ command }) => ["Run", "Running", command],
  check_command: ({ id, stop }) =>
    stop
      ? ["Stop", "Stopping", `background command ${id}`]
      : ["Check", "Checking", `background command ${id}`],
  fetch_url: ({ url }) => ["Fetch", "Fetching", url],
  use_browser: ({ action, url, site, element, text, key }) => {
    switch (action) {
      case "open":
        return ["Open", "Opening", url];
      case "click":
        return ["Click", "Clicking", `element ${element} on ${site}`];
      case "type":
        return [
          "Type",
          "Typing",
          `${text}, into element ${element} on ${site}`,
        ];
      case "press":
        return ["Press", "Pressing", `${key} on ${site}`];
      case "hover":
        return ["Point", "Pointing at", `element ${element}`];
      case "look":
        return ["Look", "Looking at", "the page"];
      default:
        return ["Browse", "Reading", "the page"];
    }
  },
  create_media: ({ kind, path }) => ["Make", `Making the ${kind}`, path],
  web_search: ({ query }) => ["Web", "Searching the web for", query],
  calculate: ({ expression }) => ["Calculate", "Calculating", expression],
  git_push: ({ remote }) => ["Push", "Pushing", remote ?? "this branch"],
  create_pull_request: ({ title }) => ["PR", "Opening a pull request", title],
  use_skill: ({ name, file }) => [
    "Skill",
    "Reading the skill",
    file ? `${name}: ${file}` : name,
  ],
  find_tools: ({ query }) => ["Tools", "Looking for tools", query],
  search_conversations: ({ query, conversation }) => [
    "Recall",
    "Looking through earlier conversations for",
    query ?? `conversation ${conversation}`,
  ],
  remember: ({ fact }) => ["Remember", "Remembering", fact],
};

const partsOf = (
  call: Call,
): [action: string, doing: string, target: string] => {
  const input = inputOf(call);
  const [action, doing, target] = TITLES[call.name]?.(input) ?? [
    printable(call.name),
    `Using ${printable(call.name)}`,
    Object.keys(input).length > 0 ? JSON.stringify(input) : "",
  ];
  return [action, doing, String(target ?? "")];
};

/** The name of a file, and then its folder, which matters less. */
function fileText(path: string): string {
  const at = path.lastIndexOf("/");
  const name = printable(path.slice(at + 1), MAX_TARGET_CHARS);
  if (at < 0 || !name) return printable(path, MAX_TARGET_CHARS);
  const folder = printable(path.slice(0, at) || "/", MAX_TARGET_CHARS);
  return `${name}  ${style.dim(folder)}`;
}

/** What a command is for, in the words of the agent, if it says so. */
function descriptionOf(call: Call): string {
  const { description } = inputOf(call);
  return call.name === "run_command" && typeof description === "string"
    ? printable(description, MAX_DESCRIPTION_CHARS)
    : "";
}

function badgeKind(call: Call): BadgeKind {
  if (explores(call) || LOOKS_OUTSIDE.has(call.name)) return "look";
  if (changesFile(call)) return "change";
  return call.name === "run_command" ? "run" : "other";
}

/**
 * One line that says what a call does, such as "Read   main.ts  src". A command
 * follows its description, unless it is shown in full elsewhere.
 */
export function callTitle(
  call: Call,
  width: number,
  showsCommand = true,
): string {
  const [action, , target] = partsOf(call);
  const { path } = inputOf(call);
  const isFile = call.name === "read_file" || changesFile(call);
  const description = descriptionOf(call);
  let shown = printable(target, MAX_TARGET_CHARS);
  if (isFile && typeof path === "string") shown = fileText(path);
  else if (description)
    shown = showsCommand ? `${description}  ${style.dim(shown)}` : description;
  const label = badge(action.padEnd(ACTION_WIDTH), badgeKind(call));
  return truncate(shown ? `${label} ${shown}` : label, width);
}

/** What is going on while a call runs, such as "Reading src/main.ts". */
export function callDoing(call: Call): string {
  const [, doing, target] = partsOf(call);
  const description = descriptionOf(call);
  if (description) return description;
  // The arguments of other tools would be hard to read.
  return TITLES[call.name] && target
    ? `${doing} ${printable(target, MAX_TARGET_CHARS)}`
    : doing;
}

export type Outcome = "ok" | "failed" | "declined";

export function outcomeOf(
  { name }: Call,
  { content, is_error: isError }: ToolResultBlock,
): Outcome {
  if (isError) return content.startsWith(DECLINED) ? "declined" : "failed";
  return SHOWS_COMMAND.has(name) && COMMAND_FAILED.test(content)
    ? "failed"
    : "ok";
}

/** The path that a call reads or changes. */
export const pathOf = (call: Call): string => String(inputOf(call).path);

/**
 * The file that a call made or changed. A picture or sound gets another ending
 * than asked for if the model made another format.
 */
export const madePath = (call: Call, result: string): string =>
  (call.name === "create_media" &&
    /^Made (.+) with .+ \([\d,.]+ KB\)\./.exec(result)?.[1]) ||
  pathOf(call);

/** Whether a call made a picture. */
export const madePicture = (call: Call): boolean =>
  call.name === "create_media" && inputOf(call).kind === "image";

/**
 * What the user must see before approving a call, besides its title. Empty if
 * the title says it all.
 */
export async function callDetails(
  call: Call,
  title: string,
  width: number,
): Promise<string> {
  const input = inputOf(call);
  const [, , target] = partsOf(call);
  if (
    (call.name === "run_command" || LOOKS_OUTSIDE.has(call.name)) &&
    // A description could look like the command.
    !descriptionOf(call) &&
    // A title that was cut has another character after it.
    `${plainText(title)}  `.includes(` ${target}  `)
  )
    return "";
  if (changesFile(call))
    return formatChange(
      await plannedChange(call.name, input),
      width,
      String(input.path),
    );
  if (call.name === "run_command")
    return wrapExactly(`$ ${showHidden(String(input.command))}`, width);
  if (call.name === "fetch_url")
    return wrapExactly(showHidden(String(input.url)), width);
  return wrapExactly(
    showHidden(`${call.name} ${JSON.stringify(call.input, null, 2)}`),
    width,
  );
}

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

const lineCount = (text: string): number =>
  text === "" ? 0 : text.replace(/\n$/, "").split("\n").length;

/** How much of a file was read: all of its lines, or which ones. */
function linesRead(call: Call, content: string): string {
  const text = content.replace(/\n?\[truncated: [^\n]*\]$/, "");
  const count = lineCount(text);
  const { offset } = inputOf(call);
  const first = typeof offset === "number" ? offset : 1;
  if (count === 0 || (first === 1 && text === content))
    return plural(count, "line");
  return count === 1 ? `line ${first}` : `lines ${first}–${first + count - 1}`;
}

/** The output of a command without the headings that are for the model. */
export function commandOutput(content: string): string {
  const [head, output = ""] = content.split("\nstdout:\n");
  const at = output.lastIndexOf("\nstderr:\n");
  const parts = [
    // What to do next is for the model.
    head === "exit code: 0" ? "" : head.replace(/ Use check_command .*/, ""),
    output.slice(0, at < 0 ? undefined : at),
    at < 0 ? "" : output.slice(at + "\nstderr:\n".length),
  ];
  return (
    parts
      .map((part) => part.replace(/^\n+/, "").trimEnd())
      .filter(Boolean)
      .join("\n") || "(no output)"
  );
}

/** What the user is asked about a call that is shown above the question. */
export function callQuestion(call: Call): string {
  if (changesFile(call))
    return `Make this change to ${printable(String(inputOf(call).path))}?`;
  if (call.name === "run_command")
    return inputOf(call).background
      ? "Run this command in the background?"
      : "Run this command?";
  if (call.name === "fetch_url") return "Open this address?";
  if (call.name === "use_browser")
    switch (inputOf(call).action) {
      case "open":
        return "Open this address in the browser?";
      case "click":
        return "Click this?";
      case "type":
        return "Type this into the page?";
      case "press":
        return "Press this key?";
    }
  if (call.name === "create_media") return "Make this file?";
  if (call.name === "web_search") return "Search the web for this?";
  return `Allow this call of ${printable(call.name)}?`;
}

export type ResultText = {
  shown: string;
  /** The complete text, if not all of it is shown. */
  full?: string;
  /** It is so short that it fits next to the title. */
  isNote?: boolean;
};

function firstLines(text: string, width: number): ResultText {
  const lines = wrapExactly(text.trimEnd(), width).split("\n");
  const hidden = lines.length - RESULT_LINES;
  // Hiding a single line would save nothing.
  if (hidden <= 1) return { shown: lines.join("\n") };
  return {
    shown: [
      ...lines.slice(0, RESULT_LINES),
      style.dim(`… ${plural(hidden, "more line")} (ctrl+o to show)`),
    ].join("\n"),
    full: text,
  };
}

/** What a tool returned, in a few lines, and whether it was known before. */
export function resultText(
  call: Call,
  result: ToolResultBlock,
  width: number,
): ResultText {
  const { output, note = "" } = splitNote(result.content);
  const text = outputText(call, { ...result, content: output }, width);
  const from = reusedFrom(note);
  if (!from) return text;
  const { shown, isNote } = text;
  const reused = `reused from ${from}`;
  return {
    ...text,
    shown: isNote ? `${shown}, ${reused}` : `${style.dim(reused)}\n${shown}`,
  };
}

function outputText(
  call: Call,
  result: ToolResultBlock,
  width: number,
): ResultText {
  const content = withoutControls(result.content);
  const outcome = outcomeOf(call, result);
  if (result.is_error) {
    const { shown, full } = firstLines(content, width);
    const color = outcome === "declined" ? style.warning : style.bad;
    return { shown: color(shown), full };
  }
  switch (call.name) {
    case "read_file":
      return {
        shown: linesRead(call, content),
        full: content,
        isNote: true,
      };
    case "use_skill":
      // The instructions are for the model; that they were read is enough.
      return {
        shown: `${plural(lineCount(content), "line")} of instructions`,
        full: content,
        isNote: true,
      };
    case "code_map":
      return {
        shown: plural((content.match(/^\d+: /gm) ?? []).length, "definition"),
        full: content,
        isNote: true,
      };
    case "search_files":
      return content.startsWith("No matches.")
        ? { shown: "no matches", full: content, isNote: true }
        : {
            shown: plural(
              content.split("\n").filter((line) => !/^\[.*\]$/.test(line))
                .length,
              "match",
              "matches",
            ),
            full: content,
            isNote: true,
          };
    case "fetch_url":
    case "use_browser":
      return {
        shown: plural(content.length, "character"),
        full: content,
        isNote: true,
      };
    case "run_command":
    case "check_command": {
      const text = firstLines(commandOutput(content), width);
      return outcome === "ok"
        ? text
        : { ...text, shown: style.bad(text.shown) };
    }
    default:
      return firstLines(content || "(no output)", width);
  }
}
