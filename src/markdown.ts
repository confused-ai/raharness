import { Lexer, Tokenizer, type Token } from "marked";

/**
 * Tries a pattern only at the start of a text. Bun tries some patterns that
 * start with `^` at every place of it, which takes seconds with a long text, as
 * Marked does so again for all that is left after each paragraph.
 */
class AtStart extends RegExp {
  constructor({ source, flags }: RegExp) {
    super(source, `${flags}y`);
  }

  override exec(text: string): RegExpExecArray | null {
    this.lastIndex = 0;
    return super.exec(text);
  }
}

type BlockRules = Tokenizer["rules"]["block"];

/**
 * The slow ones. All of them can only match at the start. The others stay as
 * they are: Marked makes new patterns out of some, or knows them by identity.
 */
const SLOW = [
  "blockquote",
  "hr",
  "html",
  "lheading",
  "lheadingAfterDef",
  "table",
] as const satisfies (keyof BlockRules)[];

function fast(rules: BlockRules): BlockRules {
  const changed = { ...rules };
  for (const name of SLOW) changed[name] = new AtStart(rules[name]);
  return changed;
}

let fastBlock: BlockRules | undefined;

/** The blocks of a Markdown text, the same as those of Marked. */
export function markdownTokens(source: string): Token[] {
  const tokenizer = new Tokenizer();
  const lexer = new Lexer({ gfm: true, tokenizer });
  fastBlock ??= fast(tokenizer.rules.block);
  tokenizer.rules = { ...tokenizer.rules, block: fastBlock };
  return lexer.lex(source);
}
