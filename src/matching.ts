/** Of a long message, such as one with a pasted log, only both ends count. */
const MAX_END_CHARS = 1_000;
/** A word in the name says more than one in the description. */
const NAME_WEIGHT = 1.5;
/** How much more a word counts that comes again and again (BM25). */
const REPEAT = 1.2;
/** How much less a word counts in a description that is longer than others. */
const LENGTH = 0.75;

/** The same for "form", "forms" and "forming". It need not be a real word. */
function stem(word: string): string {
  if (word.length < 4) return word;
  return word
    .replace(/ies$/, "y")
    .replace(/(?<=[^s])s$/, "")
    .replace(/(?<=\w{3})(?:ing|ed)$/, "")
    .replace(/(?<=\w{3})e$/, "")
    .replace(/([^aeiouls])\1$/, "$1");
}

/** Words that say nothing about what is wanted, separated by spaces. */
export const commonWords = (words: string): Set<string> =>
  new Set(words.trim().split(/\s+/).map(stem));

const allWordsOf = (text: string): string[] =>
  (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map(stem);

const wordsOf = (text: string, common: Set<string>): string[] =>
  allWordsOf(text).filter((word) => word.length > 1 && !common.has(word));

const endsOf = (text: string): string =>
  text.length > 2 * MAX_END_CHARS
    ? `${text.slice(0, MAX_END_CHARS)} ${text.slice(-MAX_END_CHARS)}`
    : text;

/** Text in which `hasPhrase` can look for whole words. */
export const phraseText = (text: string): string =>
  ` ${allWordsOf(text).join(" ")} `;

/** A long message as it is compared: both of its ends. */
export const messageText = (message: string): string =>
  phraseText(endsOf(message));

type Words = {
  name: Set<string>;
  /** How often each word is in the name and the description. */
  counts: Map<string, number>;
  length: number;
};

/** Enough for the tools, skills and facts of any real conversation. */
const MAX_KNOWN = 5_000;
/** The words of texts seen before, as the same ones come with every message. */
const known = new WeakMap<Set<string>, Map<string, Words>>();

function wordsOfItem(
  { name, description }: { name: string; description: string },
  common: Set<string>,
): Words {
  let texts = known.get(common);
  if (!texts) known.set(common, (texts = new Map()));
  const key = `${name}\n${description}`;
  const seen = texts.get(key);
  if (seen) return seen;
  const all = wordsOf(key, common);
  const counts = new Map<string, number>();
  for (const word of all) counts.set(word, (counts.get(word) ?? 0) + 1);
  const words = {
    name: new Set(wordsOf(name, common)),
    counts,
    length: all.length,
  };
  if (texts.size >= MAX_KNOWN) texts.clear();
  texts.set(key, words);
  return words;
}

export type Ranked<Item> = {
  item: Item;
  score: number;
  /** How often it has words of the message. One in the name counts twice. */
  mentions: number;
  /** How many different words of the message it has. */
  words: number;
  /** How many different words the message has that say something. */
  asked: number;
  /** How many words say what it is. */
  length: number;
};

/**
 * Compares a message with the names and descriptions of things, and returns the
 * best first. The fewer things have a word, the more it counts. No model is asked.
 */
export function rank<Item extends { name: string; description: string }>(
  message: string,
  items: Item[],
  common: Set<string>,
): Ranked<Item>[] {
  const wanted = [...new Set(wordsOf(endsOf(message), common))];
  const texts = items.map((item) => wordsOfItem(item, common));
  const usual =
    texts.reduce((sum, { length }) => sum + length, 1) / texts.length;
  const weights = wanted.map((word) => {
    const count = texts.filter(({ counts }) => counts.has(word)).length;
    return Math.log(1 + (items.length + 5) / (count + 0.5));
  });
  return items
    .map((item, index) => {
      const { name, counts, length } = texts[index];
      const damping = REPEAT * (1 - LENGTH + (LENGTH * length) / usual);
      let score = 0;
      let mentions = 0;
      let words = 0;
      wanted.forEach((word, position) => {
        const times = counts.get(word) ?? 0;
        const strength = (times * (REPEAT + 1)) / (times + damping);
        const inName = name.has(word);
        score += weights[position] * strength * (inName ? NAME_WEIGHT : 1);
        mentions += inName ? 2 : times;
        if (times > 0) words++;
      });
      const asked = wanted.length;
      return { item, score, mentions, words, asked, length };
    })
    .sort((a, b) => b.score - a.score);
}
