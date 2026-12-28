import { join } from "node:path";
import { z } from "zod";
import { limitOutput } from "./output";
import { runSearchProcess } from "./search-process";
import type { SearchRequest, SearchResult } from "./search-worker";
import { defineTool, flag, nonEmptyText, positiveInteger } from "./tool";
import { resolveSearchPath } from "./workspace-paths";

const DEFAULT_RESULTS = 50;
const MAX_RESULTS = 200;

function isRegExp(pattern: string): boolean {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

export const searchFiles = defineTool({
  name: "search_files",
  readOnly: true,
  description:
    "Search file contents under the current working directory for a regular expression. Returns matching lines as path:line: text. If the pattern is just a name, the lines that define it come first. Skips .git, node_modules, what .gitignore lists (unless path names it), binary files, and files that may contain secrets. Read-only; no approval needed.",
  input: z.object({
    pattern: nonEmptyText(
      "JavaScript regular expression to search for.",
    ).refine(isRegExp, "is not a valid regular expression."),
    path: nonEmptyText(
      "Relative file or folder to search. Default: the whole working directory.",
    ).optional(),
    case_sensitive: flag("Match case exactly. Default false.").optional(),
    max_results: positiveInteger(
      "Most matching lines to return, up to 200. Default 50.",
    ).optional(),
  }),
  effect: () => ({ kind: "read-workspace" }),
  run: async (input, { timeoutMs, signal, maxOutputChars, files }) => {
    const { root, start } = await resolveSearchPath(input.path);
    const request: SearchRequest = {
      kind: "search",
      pattern: input.pattern,
      caseSensitive: input.case_sensitive ?? false,
      maxResults: Math.min(input.max_results ?? DEFAULT_RESULTS, MAX_RESULTS),
      root,
      start,
    };
    const { output, found } = await runSearchProcess<SearchResult>(
      request,
      timeoutMs,
      signal,
    );
    const shown = limitOutput(output, maxOutputChars);
    for (const { name, version } of found)
      if (`\n${shown}`.includes(`\n${name}:`))
        files?.sawLines(join(root, name), version);
    return shown;
  },
});
