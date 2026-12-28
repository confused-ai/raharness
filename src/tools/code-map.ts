import { stat } from "node:fs/promises";
import { basename, relative } from "node:path";
import { containsSecret } from "../secrets";
import { definedNameFinder, languageOf, type Language } from "./definitions";
import { filesIn } from "./files";
import { readAhead, readContent } from "./read-ahead";

const MAX_FILES = 5_000;
const MAX_LINE_CHARS = 120;
/** So that one large file does not take up the whole map. */
const MAX_LINES_PER_FILE = 12;
const IDENTIFIER = /[\p{L}_$][\p{L}\p{N}_$]{2,}/gu;
/** Such as readFile, read_file or Reader. Others are often just words of a comment. */
const IS_TELLING = /^\p{Lu}|\p{Ll}\p{Lu}|\p{L}_\p{L}/u;
/** JavaScript modules and Rust say what other files can use. */
const SAYS_EXPORT = /^export\b/m;
const IS_MODULE = /^(?:import|export)\b/m;
const SAYS_PUB = /^[ \t]*pub\b/m;

/** How much of the rank follows the uses; the rest starts anew. */
const DAMPING = 0.85;
const ROUNDS = 25;
const FOCUS_WEIGHT = 10;
const WORD_WEIGHT = 0.1;
/** What nobody uses still counts a little, or a small program would show nothing. */
const UNUSED_WEIGHT = 0.01;

export type MapRequest = {
  kind: "map";
  /** The workspace, and the file or folder in it to map. Both are real paths. */
  root: string;
  start: string;
  /** Words of the task. What has to do with them comes first. */
  focus: string;
  maxChars: number;
};
export type MapResult = { output: string };

/** What a file takes from others by name, in JavaScript and in Python. */
const IMPORTED = [
  // Up to the next one only, or code without semicolons is read again and again.
  /\b(?:import|export)\b((?:(?!\b(?:import|export)\b)[^'"`;])*?)\bfrom\b/g,
  /\b(?:const|let|var)\s+(\{[^}]*\}|\w+)\s*=\s*(?:await\s+)?(?:require|import)\(/g,
  /^[ \t]*from\s+\S+\s+import\s+(\([^)]*\)|.*)/gm,
];
const NAMES_IMPORTS = /\.([mc]?[jt]sx?|vue|svelte|pyi?)$/i;

type Definition = {
  name: string;
  line: number;
  text: string;
  /** Other files can mean it with this name. */
  isShared: boolean;
};
export type CodeFile = {
  path: string;
  language: Language;
  definitions: Definition[];
  /** How often each name is in the file that can come from another one. */
  names: Map<string, number>;
};
type Ranked = { file: CodeFile; definition: Definition; score: number };

/** The start of the lines that other files can use, if the file tells them apart. */
function sharedStart(path: string, text: string): RegExp | undefined {
  if (path.endsWith(".rs")) return SAYS_PUB;
  return /\.([mc]?[jt]sx?|vue|svelte)$/i.test(path) && IS_MODULE.test(text)
    ? SAYS_EXPORT
    : undefined;
}

/** Undefined if the file is not code in a known language. */
export function readCode(path: string, text: string): CodeFile | undefined {
  const definedName = definedNameFinder(path);
  if (!definedName) return undefined;
  const shared = sharedStart(path, text);
  /** What is exported at another place than where it is defined. */
  const listed = new Set(
    [...text.matchAll(/^export\s*(?:type\s*)?\{([^}]*)\}/gm)].flatMap(
      ([, list]) => list.match(IDENTIFIER) ?? [],
    ),
  );
  /**
   * Other files reach what is in a class as x.name, which any name could be.
   * What is further in belongs to a function.
   */
  const isShared = (name: string, line: string): boolean => {
    if (/^(?:\t{3}| {9})/.test(line)) return false;
    if (shared && !shared.test(line)) return listed.has(name);
    return !/^\s/.test(line) || IS_TELLING.test(name);
  };
  const definitions = new Map<string, Definition>();
  text.split("\n").forEach((line, index) => {
    const name = definedName(line);
    if (name && !definitions.has(name))
      definitions.set(name, {
        name,
        line: index + 1,
        text: line.trimEnd(),
        isShared: isShared(name, line),
      });
  });
  const imported = NAMES_IMPORTS.test(path)
    ? new Set(
        IMPORTED.flatMap((pattern) => [...text.matchAll(pattern)]).flatMap(
          ([, list]) => list.match(IDENTIFIER) ?? [],
        ),
      )
    : undefined;
  const names = new Map<string, number>();
  for (const [name] of text.matchAll(IDENTIFIER))
    // A common word means what another file defines only if it is imported.
    if (IS_TELLING.test(name) || (imported?.has(name) ?? true))
      names.set(name, (names.get(name) ?? 0) + 1);
  return {
    path,
    language: languageOf(path)!,
    definitions: [...definitions.values()],
    names,
  };
}

/**
 * The definitions that the rest of the code uses most, as Aider ranks them: a
 * file passes its own rank on to the files that define what it uses.
 */
export function rankCode(files: CodeFile[], focus = ""): Ranked[] {
  const words = [...focus.toLowerCase().matchAll(IDENTIFIER)].map(([w]) => w);
  const isWanted = (text: string): boolean => {
    const lower = text.toLowerCase();
    return words.some((word) => lower.includes(word));
  };

  /**
   * A name in a language, with all files that define it. Rank goes through it,
   * not from each use to each definition: with a name such as Handler, that
   * would be thousands times thousands.
   */
  type Shared = { places: number[]; weight: number; flow: number };
  const sharedNames = new Map<Language, Map<string, Shared>>();
  files.forEach(({ definitions, language }, index) => {
    const byName = sharedNames.get(language) ?? new Map<string, Shared>();
    sharedNames.set(language, byName);
    for (const { name, isShared } of definitions) {
      if (!isShared) continue;
      const shared = byName.get(name);
      if (shared) shared.places.push(index);
      else
        byName.set(name, {
          places: [index],
          weight:
            (IS_TELLING.test(name) ? 1 : WORD_WEIGHT) *
            (isWanted(name) ? FOCUS_WEIGHT : 1),
          flow: 0,
        });
    }
  });
  const allShared = [...sharedNames.values()].flatMap((byName) => [
    ...byName.values(),
  ]);

  type Use = { shared: Shared; weight: number };
  const uses = files.map(({ names, language, definitions }) => {
    const own = new Set(
      definitions.filter(({ isShared }) => isShared).map(({ name }) => name),
    );
    const found: Use[] = [];
    // Weak signs alone, such as a common word, must not get the whole rank.
    let total = 1;
    for (const [name, count] of names) {
      const shared = sharedNames.get(language)?.get(name);
      if (!shared || own.has(name)) continue;
      const definedTimes = shared.places.length;
      // A name with many definitions says little about any of them.
      const weight = (Math.sqrt(count) * shared.weight) / definedTimes ** 2;
      found.push({ shared, weight });
      total += weight * definedTimes;
    }
    return found.map(({ shared, weight }) => ({
      shared,
      share: weight / total,
    }));
  });
  /** Collects what each definition of a name gets from all files that use it. */
  const collect = (ranks: number[]): void => {
    for (const shared of allShared) shared.flow = 0;
    uses.forEach((found, from) => {
      for (const { shared, share } of found) shared.flow += ranks[from] * share;
    });
  };

  const interest = files.map(({ path, definitions }) =>
    isWanted(path) || definitions.some(({ name }) => isWanted(name)) ? 1 : 0,
  );
  const sum = interest.reduce<number>((all, each) => all + each, 0);
  // Without a focus, or if nothing has to do with it, all files count the same.
  const anew = interest.map((each) => (sum ? each / sum : 1 / files.length));

  let ranks = anew;
  for (let round = 0; round < ROUNDS; round++) {
    const next = files.map(() => 0);
    let kept = 0;
    collect(ranks);
    for (const { places, flow } of allShared) {
      for (const to of places) next[to] += flow;
      kept += flow * places.length;
    }
    // What does not follow a use starts anew as well.
    ranks = next.map(
      (rank, index) => DAMPING * rank + (1 - DAMPING * kept) * anew[index],
    );
  }

  collect(ranks);
  return files
    .flatMap((file, index) =>
      file.definitions.map((definition) => {
        const isInner = /^\s/.test(definition.text);
        const used = definition.isShared
          ? sharedNames.get(file.language)!.get(definition.name)!.flow
          : 0;
        const unused = ranks[index] * UNUSED_WEIGHT * (isInner ? 0.1 : 1);
        return {
          file,
          definition,
          score:
            (used + unused) * (isWanted(definition.name) ? FOCUS_WEIGHT : 1),
        };
      }),
    )
    .sort((a, b) => b.score - a.score);
}

/** As many of the best as fit, by file, with the most used file first. */
export function showRanked(
  ranked: Ranked[],
  maxChars: number,
): { text: string; count: number } {
  const chosen = new Map<CodeFile, Definition[]>();
  let chars = 0;
  let count = 0;
  for (const { file, definition } of ranked) {
    const lines = chosen.get(file) ?? [];
    if (lines.length >= MAX_LINES_PER_FILE) continue;
    const text = definition.text.slice(0, MAX_LINE_CHARS).toWellFormed();
    const size =
      `${definition.line}: ${text}\n`.length +
      (lines.length === 0 ? file.path.length + 2 : 0);
    if (chars + size > maxChars) break;
    chars += size;
    count++;
    chosen.set(file, [...lines, { ...definition, text }]);
  }
  const text = [...chosen]
    .map(([{ path }, definitions]) =>
      [
        path,
        ...definitions
          .sort((a, b) => a.line - b.line)
          .map(({ line, text }) => `${line}: ${text}`),
      ].join("\n"),
    )
    .join("\n\n");
  return { text, count };
}

/** Runs in the search worker. */
export async function mapCode(request: MapRequest): Promise<MapResult> {
  const { root, start, focus, maxChars } = request;
  const paths = (await stat(start)).isDirectory() ? filesIn(start) : [start];
  const files: CodeFile[] = [];
  const notes: string[] = [];
  let secret = 0;
  for await (const content of readAhead(paths, readContent)) {
    if (content.kind !== "text") continue;
    const path = relative(root, content.path) || basename(content.path);
    if (!definedNameFinder(path)) continue;
    // The user is not asked first, so nothing secret may show up in it.
    if (containsSecret(content.text)) {
      secret++;
      continue;
    }
    if (files.length === MAX_FILES) {
      notes.push(`stopped after ${MAX_FILES} files; choose a smaller folder`);
      break;
    }
    files.push(readCode(path, content.text)!);
  }
  const ranked = rankCode(files, focus);
  const { text, count } = showRanked(ranked, maxChars);
  if (secret > 0) notes.push(`left out: ${secret} that may contain secrets`);
  const output = [
    text || "There is no code in a known language here.",
    ...(text
      ? [
          `[The ${count} most used of ${ranked.length} definitions in ${files.length} code files. The rest: search_files.]`,
        ]
      : []),
    ...notes.map((note) => `[${note}]`),
  ].join("\n");
  return { output };
}
