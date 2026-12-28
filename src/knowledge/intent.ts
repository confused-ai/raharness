/** Words that say little about the topic of a task. */
const FILLER = new Set(
  "a an the please kindly can could would you i we me us my our your to of in on at for and or is are be it its this that these those with from by as then all any there which what how do does".split(
    " ",
  ),
);
/** Two tasks that differ in one of these are never the same. */
const DECISIVE =
  /^(not|no|never|without|except|only|don't|doesn't|isn't|before|after|unless|but|instead)$/;
/**
 * Names that must be the same in both: addresses, quoted text, paths and names
 * with a dot, names as in code, and numbers. Paths and names with a dot are only
 * looked for where one can start: a long pasted key would take minutes otherwise.
 */
const NAMES =
  /https?:\/\/[^\s"'`<>)]+|`[^`]+`|"[^"\n]+"|(?<![\w@~.-])(?:[\w@~.-]*\/)+[\w@.-]*|(?<![\w-])[\w-]+(?:\.[\w-]+)+|\b[a-z]+[A-Z]\w*|\b[A-Z][a-z]+[A-Z]\w*|\b\w+(?:_\w+)+|\b\w*\d\w*\b/g;

const withoutQuotes = (name: string): string =>
  name.replace(/^[`"]|[`"]$|(?<![.,;:])[.,;:]+$/g, "");

const wordsOf = (task: string): string[] =>
  task.toLowerCase().match(/[\p{L}\p{N}]+(?:'[\p{L}]+)?/gu) ?? [];

/** What a task names, and whether it says "not" or "only", in one text. */
export function namesIn(task: string): string {
  const names = (task.match(NAMES) ?? []).map(withoutQuotes);
  const decisive = wordsOf(task).filter((word) => DECISIVE.test(word));
  return JSON.stringify([[...new Set(names)].sort(), decisive.sort()]);
}

/** The same for two tasks that differ only in spaces, case or politeness. */
export const taskKey = (task: string): string =>
  JSON.stringify([
    namesIn(task),
    task
      .toLowerCase()
      .replace(/\b(?:please|kindly)\b/g, " ")
      .replace(/\s+/g, " ")
      .replace(/ (?=[.,!?])/g, "")
      .replace(/^[ ,]+|(?<![ .!?])[ .!?]+$/g, ""),
  ]);

/** Good enough to find candidates: "tests", "tested" and "testing" are the same. */
const stem = (word: string): string =>
  word.length > 4 ? word.replace(/(?:ing|ed|es|s)$/, "") : word;

const topicOf = (task: string): Set<string> =>
  new Set(
    wordsOf(task)
      .filter((word) => !FILLER.has(word))
      .map(stem),
  );

/** How much two tasks have in common, from 0 to 1. */
export function likeness(one: string, other: string): number {
  const [a, b] = [topicOf(one), topicOf(other)];
  const { size: shared } = a.intersection(b);
  return shared === 0 ? 0 : shared / Math.min(a.size, b.size);
}
