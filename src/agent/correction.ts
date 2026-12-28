import { goesOn } from "./own-messages";

/** Of a long message, such as one with a pasted log, only the beginning counts. */
const MAX_CHARS = 400;

const CORRECTIONS = [
  /^(?:no|nope|wrong|stop)\b(?! (?:problem|worries|rush|need)\b)/i,
  /^(?:please )?(?:don'?t|do not|never)\b/i,
  /\b(?:that|this|it)(?:'?s| is| was) (?:still )?(?:wrong|incorrect|not (?:right|correct|what))\b/i,
  /\byou(?:'re| are|r)? (?:still )?(?:wrong|forgot|ignored|misunderstood|keep \w+ing|should(?:n'?t| not| have)|didn'?t)\b/i,
  /\bI (?:already |just )?(?:told you|said|asked (?:you|for))\b/i,
  /\bI (?:did not|didn'?t|never) (?:ask|want|say|mean)\b/i,
  /\b(?:from now on|next time|as I said|how (?:often|many times))\b/i,
];

/** Words that corrections have, and many other messages too. */
const HINTS =
  /\b(?:don'?t|do not|never|always|instead|rather than|mistakes?|wrong(?:ly)?|incorrect|still|not like|should(?:n'?t| not| have| be)|supposed to|why (?:did|do|are|is|would) (?:you|it|this)|stop \w+ing|prefer|actually|remember|(?:same|did|does|happen\w*|broke|fail\w*)\b.*\bag(?:ai|ia)n|ag(?:ai|ia)n (?:and|the same|you|it))\b/i;

/** Of an English message, a good part are words like these. */
const ENGLISH =
  /\b(?:the|a|an|is|are|was|it|its|this|that|these|to|of|in|on|for|from|at|by|with|without|about|into|and|or|but|you|your|i|my|me|we|our|please|can|could|do|does|did|not|no|yes|what|which|where|how|why|when|all|any|every|each|more|new|now|then|next|also|make|fix|add|run|show|use|go|get|set|write|read|change|update|remove|delete|create|check|test|tests|file|files|ok|okay|thanks|continue)\b/gi;
/** Fewer words in the letters of English are no sentence. */
const MIN_FOREIGN_WORDS = 4;
/** Other languages have a few of them too, such as "test". */
const MAX_ENGLISH_SHARE = 0.2;

const startOf = (message: string): string =>
  message.trim().slice(0, MAX_CHARS).replaceAll("’", "'");

/** Whether the user clearly corrects what was done. A guess, without a model. */
export function isCorrection(message: string): boolean {
  const start = startOf(message);
  return !goesOn(start) && CORRECTIONS.some((pattern) => pattern.test(start));
}

/**
 * Whether it is worth asking a model if a message is a correction. Which words
 * correct in other languages is not known here, so for those it always is.
 */
export function mayCorrect(message: string): boolean {
  const start = startOf(message);
  if (goesOn(start) || start.startsWith("/")) return false;
  if (isCorrection(start) || HINTS.test(start)) return true;
  const letters = start.replace(/[^\p{L}]/gu, "");
  // Accents alone can be in a name.
  if (/[^\p{Script=Latin}]/u.test(letters)) return true;
  const words = start.match(/\p{L}{2,}/gu)?.length ?? 0;
  const english = start.match(ENGLISH)?.length ?? 0;
  return words >= MIN_FOREIGN_WORDS && english < words * MAX_ENGLISH_SHARE;
}
