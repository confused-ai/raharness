import { extname } from "node:path";

/** Longer lines are generated code. Also keeps the patterns below quick. */
const MAX_LINE_CHARS = 400;
const ANY_NAME = String.raw`[\p{L}_$][\p{L}\p{N}_$]*`;
/** What looks like a method, but is a statement. */
const STATEMENTS =
  "if|for|while|switch|catch|with|function|return|else|do|try|new|await|super|using|lock|foreach|elseif|when|guard|match|unless|until";

/** A variable inside a function is of no use to somebody who looks for a place. */
const LOCAL = /^\s+(?:const|let|var)\s/;

const words = (list: string): string => String.raw`(?:(?:${list})\s+)*`;

/** Lines that define NAME, by the kind of language. */
const SCRIPT = [
  String.raw`^\s*${words("export|default|declare|abstract|async")}(?:function\b\s*\*?|class|interface|type|enum|const enum|namespace)\s*(?<=[\s*])NAME(?![\w$])`,
  String.raw`^\s*${words("export|declare")}(?:const|let|var)\s+NAME(?![\w$])`,
  // A method. A call can end the same way only with a function in it.
  String.raw`^\s+${words("public|private|protected|static|override|async|get|set")}[*#]?(?!(?:${STATEMENTS})\b)NAME\s*(?:<[^()]*>)?\((?!.*(?:=>|\bfunction\b)).*\).*\{\s*$`,
  String.raw`^\s+${words("public|private|protected|static|override|readonly")}#?NAME\s*(?::[^=]*)?=\s*(?:async\s*)?(?:\([^)]*\)|\w+)[^=]*=>`,
];
const PYTHON = [
  String.raw`^\s*(?:async\s+)?(?:def|class)\s+NAME\b`,
  String.raw`^NAME\s*(?::[^=]+)?=(?!=)`,
];
const GO = [
  String.raw`^func\s+(?:\([^)]*\)\s*)?NAME\b`,
  String.raw`^(?:type|var|const)\s+NAME\b`,
];
const RUST = [
  String.raw`^\s*(?:pub(?:\([^)]*\))?\s+)?${words(`default|const|async|unsafe|extern|"C"`)}(?:fn|struct|enum|trait|type|mod|union|const|static|static mut|macro_rules!)\s+NAME\b`,
];
/** Java, C#, Kotlin, Swift, Scala and Dart. */
const TYPED_MODIFIERS =
  "public|private|protected|internal|fileprivate|open|static|final|abstract|sealed|override|virtual|async|partial|readonly|synchronized|native|default|data|inline|suspend|case|implicit|lazy|mutating|unsafe|extern|companion|indirect|inner|operator|tailrec|required|convenience";
const TYPED = [
  String.raw`^\s*(?:@\w+\s+)?${words(TYPED_MODIFIERS)}(?:class|interface|@interface|enum|enum class|record|struct|object|trait|protocol|extension|actor|mixin|namespace|typealias|type|func|fun|def)\s+(?:<[^>]*>\s*)?(?:\w+\.)?NAME\b`,
  // A method: a modifier, the type of its result, its name.
  String.raw`^\s*(?:${TYPED_MODIFIERS})\s[\w\s<>\[\],.?]*\s(?!(?:${STATEMENTS})\b)NAME\s*(?:<[^>]*>)?\([^;]*$`,
];
const PHP = [
  String.raw`^\s*${words("public|private|protected|static|final|abstract|readonly")}(?:function\s+&?|class\s+|interface\s+|trait\s+|enum\s+|const\s+)NAME\b`,
];
const RUBY = [
  String.raw`^\s*(?:def\s+(?:self\.)?|class\s+|module\s+)(?:\w+::)*NAME(?![\w$])`,
  String.raw`^\s*(?=[A-Z])NAME\s*=(?!=)`,
];
const C = [
  String.raw`^\s*#\s*define\s+NAME\b`,
  String.raw`^\s*(?:typedef\s+)?(?:struct|class|enum class|enum|union|namespace)\s+NAME\b[^;(]*$`,
  // A function. Those of other files are only declared, which ends with ;
  String.raw`^(?!(?:${STATEMENTS}|typedef|else)\b)[A-Za-z_][\w\s*&:<>,]*[\s*&:]NAME\s*\([^;]*$`,
];
const SQL = [
  String.raw`^\s*create\s+${words("or|replace|temp|temporary|unique|materialized|global|local")}(?:table|view|function|procedure|index|trigger|type|schema|sequence)\s+(?:if\s+not\s+exists\s+)?(?:["\x60\[]?\w+["\x60\]]?\.)?["\x60\[]?NAME\b`,
];
const SHELL = [
  String.raw`^\s*(?:function\s+)?NAME\s*\(\)`,
  String.raw`^\s*function\s+NAME\b`,
];

const LANGUAGES: [endings: string, patterns: string[]][] = [
  ["ts tsx mts cts js jsx mjs cjs vue svelte", SCRIPT],
  ["py pyi", PYTHON],
  ["go", GO],
  ["rs", RUST],
  ["java cs kt kts swift scala dart", TYPED],
  ["php", PHP],
  ["rb", RUBY],
  ["c h cc cpp cxx hh hpp hxx m mm", C],
  ["sql", SQL],
  ["sh bash zsh", SHELL],
];
/** Files of the same language have the same patterns. */
export type Language = readonly string[];
const PATTERNS = new Map<string, Language>(
  LANGUAGES.flatMap(([endings, patterns]) =>
    endings.split(" ").map((ending) => [`.${ending}`, patterns]),
  ),
);

/** Undefined for files that are not code in a known language. */
export const languageOf = (path: string): Language | undefined =>
  PATTERNS.get(extname(path).toLowerCase());

/** `wanted` is a pattern for the name. Undefined for files that are not code. */
function patternsFor(path: string, wanted: string): RegExp[] | undefined {
  const patterns = languageOf(path);
  const flags = patterns === SQL ? "iu" : "u";
  return patterns?.map(
    (pattern) =>
      new RegExp(
        pattern.replace("NAME", () => wanted),
        flags,
      ),
  );
}

export type IsDefinition = (line: string) => boolean;

/**
 * Tells by the look of a line whether it defines something, or this name. It
 * needs no index and no language server, which would run code of the project.
 * Undefined for files that are not code in a known language.
 */
export function definitionFinder(
  path: string,
  name?: string,
): IsDefinition | undefined {
  // The only character of a name that means something in a pattern.
  const wanted = name?.replaceAll("$", String.raw`\$`) ?? ANY_NAME;
  const all = patternsFor(path, wanted);
  return (
    all &&
    ((line) =>
      line.length <= MAX_LINE_CHARS &&
      all.some((pattern) => pattern.test(line)))
  );
}

/** Tells which name a line defines, except for variables inside a function. */
export function definedNameFinder(
  path: string,
): ((line: string) => string | undefined) | undefined {
  const all = patternsFor(path, `(?<name>${ANY_NAME})`);
  return (
    all &&
    ((line) => {
      if (line.length > MAX_LINE_CHARS || LOCAL.test(line)) return undefined;
      for (const pattern of all) {
        const name = pattern.exec(line)?.groups?.name;
        if (name) return name;
      }
      return undefined;
    })
  );
}

/** The name that a search is for, if it is for nothing else. */
export const searchedName = (pattern: string): string | undefined =>
  /^(?:\\b)?([\p{L}_$][\p{L}\p{N}_$]{2,})(?:\\b)?$/u.exec(
    pattern.replace(/^\\\$/, "$"),
  )?.[1];

const MAX_OUTLINE_LINES = 40;
const MAX_OUTLINE_LINE_CHARS = 100;

/** What is defined in a file from a line on, or undefined if that is nothing. */
export function outline(
  path: string,
  content: string,
  from: number,
): string | undefined {
  const isDefinition = definitionFinder(path);
  if (!isDefinition) return undefined;
  const all = content
    .split("\n")
    .map((line, index) => ({ line: line.trimEnd(), number: index + 1 }))
    .filter(
      ({ line, number }) =>
        number >= from && !LOCAL.test(line) && isDefinition(line),
    );
  // In a long file, what is inside of classes has to go first.
  const outer = all.filter(({ line }) => !/^\s/.test(line));
  const chosen =
    all.length > MAX_OUTLINE_LINES && outer.length > 1 ? outer : all;
  if (chosen.length === 0) return undefined;
  const shown = chosen
    .slice(0, MAX_OUTLINE_LINES)
    .map(
      ({ line, number }) =>
        `${number}: ${line.slice(0, MAX_OUTLINE_LINE_CHARS)}`,
    );
  const more = chosen.length - shown.length;
  return [...shown, ...(more > 0 ? [`and ${more} more`] : [])].join("\n");
}
