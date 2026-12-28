import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname } from "node:path";
import { rank } from "../matching";
import { containsSecret, hideSecrets } from "../secrets";
import { TASK_WORDS } from "../skills/match";
import { writeAtomically } from "../tools/write-atomically";

export const MAX_MEMORY_CHARS = 100_000;
/** What is sent with every request, for each of the two files: about 1,000 tokens. */
const MAX_ALWAYS_CHARS = 4_000;
const MAX_MATCHES = 5;
export const MAX_FACT_CHARS = 500;
/** Rules matter most, so many more of them are sent than anyone has. */
const MAX_RULES_CHARS = 8_000;
const MAX_REPEATED_RULES = 3;
/** One word in common can be chance. */
const MIN_RULE_WORDS = 2;
/** A match needs this much: about one word that few facts have. */
const MIN_SCORE = 1.8;
const MIN_SHARE_OF_BEST = 0.5;
const MAX_SUGGESTIONS = 3;

/** Where facts are kept: those for every folder, and those for this one. */
export type MemoryFiles = { everywhere: string; folder: string };
export type MemoryScope = keyof MemoryFiles;

/** The user may edit the files, so any line can be a fact. Comments are not. */
const isFact = (line: string): boolean =>
  line.trim() !== "" && !line.startsWith("<!--");

/** A mistake that must not come again. The user may also write one by hand. */
const RULE = /^\s*[-*]\s+rule:\s+/i;
export const isRule = (line: string): boolean => RULE.test(line);

const linesOf = (text: string): string[] =>
  hideSecrets(text.slice(0, MAX_MEMORY_CHARS))
    .toWellFormed()
    .split(/\r?\n/)
    .map((line) => line.trimEnd());

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

const readFacts = (file: string): string[] =>
  linesOf(readText(file)).filter(isFact);

/** The newest that fit, in their order. New facts are added at the end. */
function newest(
  facts: string[],
  maxChars: number,
): { shown: string[]; older: string[] } {
  let chars = 0;
  let first = facts.length;
  while (first > 0 && chars + facts[first - 1].length < maxChars)
    chars += facts[--first].length + 1;
  return { shown: facts.slice(first), older: facts.slice(0, first) };
}

/** The lines of both files under one another. */
const listed = (everywhere: string[], folder: string[]): string[] => [
  ...everywhere,
  ...(folder.length > 0 ? ["Only for this folder:"] : []),
  ...folder,
];

/** What the user wants agents to know, as it was when it was read. */
export class Memory {
  /** The facts that every request has. Empty if there are none. */
  readonly always: string;
  /** The same for the rules, which are not among the facts. */
  readonly rules: string;
  /** Too many to send all of them with every request. */
  private readonly older: string[];

  constructor(
    readonly everywhere: string[] = [],
    readonly folder: string[] = [],
  ) {
    const factsOf = (lines: string[]) =>
      newest(
        lines.filter((line) => !isRule(line)),
        MAX_ALWAYS_CHARS,
      );
    const rulesOf = (lines: string[]) =>
      newest(lines.filter(isRule), MAX_RULES_CHARS);
    const general = factsOf(everywhere);
    const here = factsOf(folder);
    const generalRules = rulesOf(everywhere);
    const rulesHere = rulesOf(folder);
    this.rules = listed(generalRules.shown, rulesHere.shown).join("\n");
    this.older = [
      ...general.older,
      ...here.older,
      ...generalRules.older,
      ...rulesHere.older,
    ];
    this.always = [
      ...listed(general.shown, here.shown),
      ...(this.older.length > 0
        ? [
            `(${this.older.length} older facts are not listed. Those that fit a message come with it.)`,
          ]
        : []),
    ].join("\n");
  }

  static read(files: MemoryFiles): Memory {
    return new Memory(readFacts(files.everywhere), readFacts(files.folder));
  }

  /** For the system prompt. Empty if nothing is saved. */
  get prompt(): string {
    return [
      ...(this.always
        ? [`What the user asked you to remember:\n${this.always}`]
        : []),
      ...(this.rules
        ? [
            `Mistakes that you made before, each as the rule that prevents it. The user does not want to correct you twice: before you act and before you answer, check every rule that applies.\n${this.rules}`,
          ]
        : []),
    ].join("\n\n");
  }

  /** Everything that agents may hear of it. */
  get all(): string[] {
    return [...this.everywhere, ...this.folder];
  }

  /** The older facts that have words of the message, the best first. */
  matching(message: string): string[] {
    const ranked = rankFacts(message, this.older);
    const best = ranked[0]?.score ?? 0;
    return ranked
      .filter(
        ({ score }) => score >= MIN_SCORE && score >= best * MIN_SHARE_OF_BEST,
      )
      .slice(0, MAX_MATCHES)
      .map(({ item }) => item.description);
  }
}

/** The rules that a message is about, the best first, to say them once more. */
export const fittingRules = (message: string, { all }: Memory): string[] =>
  rankFacts(message, all.filter(isRule))
    .filter(({ words }) => words >= MIN_RULE_WORDS)
    .slice(0, MAX_REPEATED_RULES)
    .map(({ item }) => item.description);

const rankFacts = (text: string, facts: string[]) =>
  rank(
    text,
    facts.map((description) => ({ name: "", description })),
    TASK_WORDS,
  );

/** The same for a fact with and without its bullet and date, in any case. */
const plain = (fact: string): string =>
  fact
    .replace(/^\s*[-*]\s+/, "")
    .replace(/^\s*rule:\s+/i, "")
    .replace(/\s*\(\d{4}-\d\d-\d\d\)\s*$/, "")
    .replace(/\s+/g, " ")
    .replace(/[.\s]+$/, "")
    .toLowerCase();

export type SavedFact = { scope: MemoryScope; line: string };

const savedFacts = (files: MemoryFiles): SavedFact[] =>
  (["folder", "everywhere"] as const).flatMap((scope) =>
    readFacts(files[scope]).map((line) => ({ scope, line })),
  );

/** Whether exactly this is known already, everywhere or in this folder. */
export const isKnown = (files: MemoryFiles, fact: string): boolean =>
  savedFacts(files).some(({ line }) => plain(line) === plain(fact));

/** The one fact that is meant. Throws, and names those that come close. */
export function findFact(files: MemoryFiles, text: string): SavedFact {
  const facts = savedFacts(files);
  const wanted = plain(text);
  const same = facts.filter(({ line }) => plain(line) === wanted);
  if (same.length > 0) return same[0];
  const parts = wanted
    ? facts.filter(({ line }) => plain(line).includes(wanted))
    : [];
  if (parts.length === 1) return parts[0];
  const close =
    parts.length > 1
      ? parts.map(({ line }) => line)
      : rankFacts(
          text,
          facts.map(({ line }) => line),
        )
          .filter(({ score }) => score > 0)
          .map(({ item }) => item.description);
  throw new Error(
    (parts.length > 1
      ? "Several saved facts have this in them."
      : "No saved fact says this.") +
      (close.length > 0
        ? ` Give one of these in full:\n${close.slice(0, MAX_SUGGESTIONS).join("\n")}`
        : ""),
  );
}

/** A fact as one line. Throws if it must not be saved. */
export function checkedFact(text: string): string {
  const fact = text.replace(/[\s\p{Cc}]+/gu, " ").trim();
  if (!fact) throw new Error("There is nothing to remember in this.");
  if (fact.length > MAX_FACT_CHARS)
    throw new Error(
      `A fact can have up to ${MAX_FACT_CHARS} characters; this one has ${fact.length}.`,
    );
  if (containsSecret(fact))
    throw new Error("This looks like a secret. Secrets are not saved.");
  return fact;
}

type NewFact = {
  /** As `checkedFact` returned it. */
  fact: string;
  scope: MemoryScope;
  /** The saved one that it takes the place of. */
  old?: SavedFact;
  isRule?: boolean;
  /** Written into the file of a folder, for the user to see. */
  workspace: string;
};

export async function saveFact(
  files: MemoryFiles,
  { fact, scope, old, isRule = false, workspace }: NewFact,
): Promise<void> {
  const today = new Date().toLocaleDateString("en-CA");
  const isSameFile = old?.scope === scope;
  // First the new one: a crash in between must not lose both.
  await changeMemory(files[scope], {
    add: `- ${isRule ? "Rule: " : ""}${fact} (${today})`,
    title: scope === "folder" ? `Only for ${workspace}` : undefined,
    ...(isSameFile && { remove: old.line }),
  });
  if (old && !isSameFile)
    await changeMemory(files[old.scope], { remove: old.line });
}

/**
 * Removes one line and adds another. Everything else in the file stays as the
 * user wrote it. Follows a link, so that the file it leads to is changed.
 */
export async function changeMemory(
  file: string,
  { remove, add, title }: { remove?: string; add?: string; title?: string },
): Promise<void> {
  const text = readText(file);
  const lines = text.split(/\r?\n/);
  while (lines.at(-1)?.trim() === "") lines.pop();
  if (remove !== undefined) {
    // What agents see of a line has no secrets, so it can differ from the file.
    const at = lines.findIndex((line) => linesOf(line)[0] === remove);
    if (at < 0) throw new Error("The memory was changed meanwhile. Try again.");
    lines.splice(at, 1);
  }
  if (lines.length === 0 && add !== undefined && title)
    lines.push(`<!-- ${title.replaceAll("--", "- -")} -->`);
  if (add !== undefined) lines.push(add);
  const content = lines.length > 0 ? `${lines.join("\n")}\n` : "";
  if (add !== undefined && content.length > MAX_MEMORY_CHARS)
    throw new Error(`The memory is full. The user can shorten ${file}.`);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  await writeAtomically(realPath(file), content, 0o600);
}

function realPath(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}
