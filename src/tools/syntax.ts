import { extname } from "node:path";
import { JSONC, YAML } from "bun";

/** Parsing blocks everything else, and takes about 1 ms for 1,000 characters. */
const MAX_CHARS = 200_000;
const MAX_MESSAGE_CHARS = 200;

/**
 * Bun runs "macros", functions that an import names, while it parses. A file of a
 * project must never run code here, outside the sandbox. Not in Bun's types.
 */
const WITHOUT_MACROS = { macro: false } as object;
const MACROS_FOUND = "Macros are disabled";

function parseCode(loader: "ts" | "tsx" | "jsx") {
  return (text: string): void => {
    new Bun.Transpiler({ loader, ...WITHOUT_MACROS }).scan(text);
  };
}

/** Many tools accept comments and trailing commas, so they are not a mistake. */
function parseJson(text: string): void {
  try {
    JSON.parse(text);
  } catch {
    JSONC.parse(text);
  }
}

/** Templates of Helm or Jinja are only YAML once they have been filled in. */
function parseYaml(text: string): void {
  if (!/\{\{|\{%/.test(text)) YAML.parse(text);
}

const PARSERS: Record<string, (text: string) => void> = {
  ".ts": parseCode("ts"),
  ".mts": parseCode("ts"),
  ".cts": parseCode("ts"),
  ".tsx": parseCode("tsx"),
  ".js": parseCode("jsx"),
  ".mjs": parseCode("jsx"),
  ".cjs": parseCode("jsx"),
  ".jsx": parseCode("jsx"),
  ".json": parseJson,
  ".jsonc": parseJson,
  ".yaml": parseYaml,
  ".yml": parseYaml,
};

type ParseError = { message?: string; position?: { line: number } | null };

/** Why a file cannot be parsed. Undefined if it can, or if nobody can tell. */
function syntaxError(path: string, text: string): string | undefined {
  const parse = PARSERS[extname(path).toLowerCase()];
  if (!parse || text.length > MAX_CHARS) return undefined;
  try {
    parse(text);
    return undefined;
  } catch (error) {
    const [first = error] =
      error instanceof AggregateError ? (error.errors as unknown[]) : [];
    const { message = "", position } = first as ParseError;
    if (message.includes(MACROS_FOUND)) return undefined;
    const place = position ? `line ${position.line}: ` : "";
    return place + message.slice(0, MAX_MESSAGE_CHARS);
  }
}

/**
 * What to tell the model if a file cannot be parsed after a change. `before` is
 * undefined for a new file.
 */
export function syntaxNote(
  path: string,
  before: string | undefined,
  after: string,
): string | undefined {
  const problem = syntaxError(path, after);
  if (problem === undefined) return undefined;
  const wasBroken =
    before !== undefined && syntaxError(path, before) !== undefined;
  return `The change was made, but the file ${wasBroken ? "still does not parse" : "does not parse now"}: ${problem}`;
}
