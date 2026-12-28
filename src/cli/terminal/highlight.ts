import chalk, { type ChalkInstance } from "chalk";
import type { createLowlight } from "lowlight";
import { color } from "./style";

type Highlighter = ReturnType<typeof createLowlight>;
type Node = ReturnType<Highlighter["highlight"]>["children"][number];

const COLORS: Record<string, ChalkInstance> = {
  keyword: color.magenta,
  literal: color.magenta,
  built_in: color.cyan,
  type: color.cyan,
  title: color.blue,
  section: color.blue,
  name: color.blue,
  string: color.green,
  regexp: color.green,
  addition: color.green,
  number: color.yellow,
  attr: color.yellow,
  attribute: color.yellow,
  symbol: color.yellow,
  variable: color.yellow,
  meta: chalk.dim,
  comment: chalk.dim,
  quote: chalk.dim,
  deletion: color.red,
};

// Loading the languages takes a moment, so only when code is shown.
let highlighter: Highlighter | undefined;

function loadHighlighter(): Highlighter {
  const lowlight = require("lowlight") as typeof import("lowlight");
  return lowlight.createLowlight(lowlight.common);
}

function colored(node: Node): string {
  if (node.type === "text") return node.value;
  if (node.type !== "element") return "";
  const text = node.children.map(colored).join("");
  const classNames = node.properties.className;
  const kind = Array.isArray(classNames)
    ? String(classNames[0]).replace(/^hljs-/, "")
    : "";
  return COLORS[kind]?.(text) ?? text;
}

/** For such a word, some languages need seconds: they try from every letter. */
const LONG_WORD = /(?<!\w)\w{1000}/;

/** Colors code. Unknown languages stay as they are. */
export function highlight(code: string, language: string): string {
  if (LONG_WORD.test(code)) return code;
  highlighter ??= loadHighlighter();
  if (!highlighter.registered(language)) return code;
  return highlighter.highlight(language, code).children.map(colored).join("");
}
