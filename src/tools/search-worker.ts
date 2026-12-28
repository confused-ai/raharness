import { stat } from "node:fs/promises";
import { basename, relative } from "node:path";
import { containsSecret } from "../secrets";
import { mapCode, type MapRequest } from "./code-map";
import { definitionFinder, searchedName } from "./definitions";
import { filesIn } from "./files";
import { versionOf } from "./known-files";
import { MAX_FILE_BYTES, readAhead, readContent } from "./read-ahead";

const MAX_FILES = 20_000;
const MAX_LINE_CHARS = 300;
/** Characters shown before a match that is far into a long line. */
const CHARS_BEFORE_MATCH = 100;
/** A name that is defined in more places says little about any of them. */
const MAX_DEFINITIONS = 10;
/** How long to go on for definitions alone, once there are enough matches. */
const EXTRA_MS = 2_000;
/** Up to so many files, those without a match are named as well. */
const MAX_NAMED_FILES = 20;

export type SearchRequest = {
  kind: "search";
  pattern: string;
  caseSensitive: boolean;
  maxResults: number;
  /** The workspace, and the file or folder in it to search. Both are real paths. */
  root: string;
  start: string;
};

export type SearchResult = {
  output: string;
  /** The files with matches: as the output names them, and in which version. */
  found: { name: string; version: string }[];
};

/** Lines end with \n or \r\n. */
function* linesOf(text: string): Generator<string> {
  let start = 0;
  for (
    let end = text.indexOf("\n");
    end >= 0;
    end = text.indexOf("\n", start)
  ) {
    yield text.slice(
      start,
      end > start && text[end - 1] === "\r" ? end - 1 : end,
    );
    start = end + 1;
  }
  yield text.slice(start);
}

/** The part of a long line around the match. */
function excerpt(line: string, matchAt: number): string {
  const from =
    matchAt < MAX_LINE_CHARS - CHARS_BEFORE_MATCH
      ? 0
      : matchAt - CHARS_BEFORE_MATCH;
  const to = from + MAX_LINE_CHARS;
  // Cutting can leave half an emoji at either end.
  const text = line
    .slice(from, to)
    .replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "");
  return `${from > 0 ? "..." : ""}${text}${to < line.length ? "..." : ""}`;
}

/** Whoever looks for a name mostly wants to know what it is. */
function definitionsFirst(
  results: string[],
  definitions: string[],
  maxResults: number,
): string {
  const first = definitions.slice(0, maxResults);
  const others = results
    .filter((result) => !definitions.includes(result))
    .slice(0, maxResults - first.length);
  if (first.length === 0 || others.length === 0)
    return [...first, ...others].join("\n");
  return ["Defined at:", ...first, "Other matches:", ...others].join("\n");
}

async function search(request: SearchRequest): Promise<SearchResult> {
  const { root, start, maxResults } = request;
  const pattern = new RegExp(request.pattern, request.caseSensitive ? "" : "i");
  /** Set while it is worth finding out where this name is defined. */
  let name = searchedName(request.pattern);
  let definitions: string[] = [];
  const results: string[] = [];
  let hasMore = false;
  let stopAt = Infinity;
  const found: SearchResult["found"] = [];
  const notes: string[] = [];
  let scanned = 0;
  let secret = 0;
  let large = 0;
  let isIgnored = false;
  /** The files that were searched, as long as they are few. */
  const searched: string[] = [];

  const isFolder = (await stat(start)).isDirectory();
  const paths = isFolder ? filesIn(start, () => (isIgnored = true)) : [start];
  search: for await (const content of readAhead(paths, readContent)) {
    if (content.kind === "secret") {
      secret++;
      continue;
    }
    if (++scanned > MAX_FILES) {
      notes.push(`stopped after ${MAX_FILES} files; choose a smaller folder`);
      break;
    }
    if (content.kind === "large") large++;
    if (content.kind !== "text") continue;
    const { path, text, bytes } = content;
    // The user is not asked before a search, so nothing secret may show up in
    // it. This comes first: whether a secret file matched is not told either.
    if (containsSecret(text)) {
      secret++;
      continue;
    }
    const isDefinition = name ? definitionFinder(path, name) : undefined;
    if (Date.now() > stopAt) break;
    // Past the limit, only a definition is still of interest.
    if (hasMore && !(isDefinition && text.includes(name!))) continue;
    const shownPath = relative(root, path) || basename(path);
    if (searched.length <= MAX_NAMED_FILES) searched.push(shownPath);
    let lineNumber = 0;
    for (const line of linesOf(text)) {
      lineNumber++;
      const matchAt = line.search(pattern);
      if (matchAt < 0) continue;
      const defines = name !== undefined && isDefinition?.(line);
      if (results.length === maxResults && !hasMore) {
        hasMore = true;
        stopAt = Date.now() + EXTRA_MS;
      }
      if (hasMore && !defines) {
        if (name === undefined) break search;
        continue;
      }
      if (found.at(-1)?.name !== shownPath)
        found.push({ name: shownPath, version: versionOf(bytes) });
      const result = `${shownPath}:${lineNumber}: ${excerpt(line, matchAt)}`;
      if (!hasMore) results.push(result);
      if (!defines) continue;
      definitions.push(result);
      if (definitions.length <= MAX_DEFINITIONS) continue;
      name = undefined;
      definitions = [];
      if (hasMore) break search;
    }
  }
  if (hasMore)
    notes.push(`more than ${maxResults} matches; narrow the pattern or path`);
  if (secret > 0)
    notes.push(`not searched: ${secret} that may contain secrets`);
  if (large > 0)
    notes.push(`not searched: ${large} over ${MAX_FILE_BYTES} bytes`);
  // Only then does it matter: otherwise the matches are what was looked for.
  if (isIgnored && results.length === 0)
    notes.push("not searched: what .gitignore lists; name its path to do so");
  // The same thing often has another name in a setting or a text. Among a few
  // files, the names of the others show where that could be.
  if (isFolder && !hasMore && searched.length <= MAX_NAMED_FILES) {
    const matched = new Set(found.map(({ name }) => name));
    const others = searched.filter((each) => !matched.has(each));
    if (others.length > 0) notes.push(`no match in: ${others.join(", ")}`);
  }
  const output = [
    results.length > 0
      ? definitionsFirst(results, definitions, maxResults)
      : "No matches.",
    ...notes.map((note) => `[${note}]`),
  ].join("\n");
  return { output, found };
}

// Runs as its own process: a slow pattern blocks the thread it runs on, and
// only killing the process stops it.
export async function runSearchWorker(): Promise<void> {
  const request = JSON.parse(await Bun.stdin.text()) as
    SearchRequest | MapRequest;
  const result =
    request.kind === "map" ? await mapCode(request) : await search(request);
  process.stdout.write(JSON.stringify(result));
}

if (import.meta.main) await runSearchWorker();
