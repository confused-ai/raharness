import {
  commonWords,
  messageText,
  phraseText,
  rank,
  type Ranked,
} from "../matching";
import type { Skill } from "./load";

const MAX_MATCHES = 3;
/** A match needs this much: about one word that is the topic of few skills. */
const MIN_SCORE = 1.8;
/** Those that fit much worse than the best one are left out. */
const MIN_SHARE_OF_BEST = 0.5;
/** A description of so few words names nothing in passing. */
const SHORT_WORDS = 20;
/** A keyword counts about as much as a rare word in the name of a skill. */
const KEYWORD = 6;
/** For each further word of a phrase. */
const MORE = 3;
/** So many words of a description say that a skill fits without a keyword. */
const MIN_WORDS = 2;

/** After a keyword, or without a word of `MAKING`, these say it is about code. */
const CODE_WORDS =
  commonWords(`api argument array async attribute backend boolean buffer button cache callback class column
  component config constant constructor controller css dependency div endpoint enum env event exception field
  footer function handler hash header hook html id import index input int integer interface json key layer line
  loader login loop memory method middleware model module node null object package param parameter parse parser
  path prop property query regex render response route router schema selector server session state string struct
  style tag token type undefined upload url validation validator variable widget`);
/** Who asks for something new wants the thing itself. */
const MAKING = commonWords(
  `create design draw generate illustrate make making need prepare produce record want write`,
);

/** Words that say nothing about the kind of task, when all tasks are about code. */
export const TASK_WORDS =
  commonWords(`a about add after app all also an and another any anything are as ask at be been before build but by can code
  change check could create do does done each error etc even every existing file find first fix for from function
  get give go good had has have help here how i if in include into is it its just kind know let
  like look made make many may me mention more most my name need new no not now of on one only open or
  other our out please project put read request run same see set should show so some someone
  something such support take task tell test than that the their them then there these they thing this
  those through to tool trigger try type up update us use user using want was way we well what
  when whenever where whether which while who why will with work working would write you your`);

/** As it is in a text whose words are shortened. */
const CODE = phraseText("code");

/** The keywords of skills as they are compared, made once for each skill. */
const known = new WeakMap<string[], string[]>();

function phrasesOf(keywords: string[]): string[] {
  let phrases = known.get(keywords);
  if (!phrases) {
    // An ordinary word says nothing, also when a skill has it as a keyword.
    phrases = [...new Set(keywords.map(phraseText))].filter((phrase) =>
      phrase.split(" ").some((word) => word !== "" && !TASK_WORDS.has(word)),
    );
    known.set(keywords, phrases);
  }
  return phrases;
}

/**
 * What a skill with keywords is worth in a message, 0 if it does not fit.
 * "The invoice class" is about code and not about invoices, and so is "add the
 * logo to the router", unless the skill itself is about such things.
 */
function scoreOf(text: string, { item, score, words }: Ranked<Skill>): number {
  const { keywords = [], description } = item;
  const own = phraseText(`${keywords.join(" ")} ${description}`);
  const isForCode = own.includes(CODE);
  const isCode = (word: string): boolean =>
    !isForCode && CODE_WORDS.has(word) && !own.includes(` ${word} `);
  const all = text.trim().split(" ");
  const isAboutCode = all.some(isCode) && !all.some((word) => MAKING.has(word));

  let byKeyword = 0;
  for (const phrase of phrasesOf(keywords)) {
    const count = phrase.split(" ").length - 2;
    if (count === 1 && isAboutCode) continue;
    let at = text.indexOf(phrase);
    while (at >= 0 && isCode(text.slice(at + phrase.length).split(" ", 1)[0]))
      at = text.indexOf(phrase, at + 1);
    if (at >= 0) byKeyword += KEYWORD + (count - 1) * MORE;
  }
  const fits = byKeyword > 0 || (words >= MIN_WORDS && !isAboutCode);
  return fits ? byKeyword + score : 0;
}

/**
 * The skills that fit the message, the best first. Keywords say most. Without
 * one, several words of the description are needed.
 */
export function matchingSkills(message: string, skills: Skill[]): Skill[] {
  const text = messageText(message);
  const scored = rank(message, skills, TASK_WORDS).map((ranked) => {
    const { item: skill, score } = ranked;
    if (skill.keywords?.length) return { skill, score: scoreOf(text, ranked) };
    // One word that a long description has in passing says too little.
    const isPassing = ranked.mentions < 2 && ranked.length > SHORT_WORDS;
    return { skill, score: isPassing ? 0 : score };
  });
  const best = Math.max(...scored.map(({ score }) => score));
  return scored
    .filter(
      ({ score }) => score >= MIN_SCORE && score >= best * MIN_SHARE_OF_BEST,
    )
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_MATCHES)
    .map(({ skill }) => skill);
}
