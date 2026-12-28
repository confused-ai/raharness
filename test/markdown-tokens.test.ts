import { expect, test } from "bun:test";
import { Lexer } from "marked";
import { join } from "node:path";
import { renderOpen } from "../src/cli/terminal/markdown";
import { markdownTokens } from "../src/markdown";

const ROOT = join(import.meta.dir, "..");
const expectSame = (text: string) =>
  expect(JSON.stringify(markdownTokens(text))).toBe(
    JSON.stringify(new Lexer({ gfm: true }).lex(text)),
  );

test("reads texts like Marked does", async () => {
  const names = ["*.md", "docs/*.md", "src/skills/built-in/*/SKILL.md"];
  let count = 0;
  for (const name of names)
    for await (const path of new Bun.Glob(name).scan(ROOT)) {
      expectSame(await Bun.file(join(ROOT, path)).text());
      count++;
    }
  expect(count).toBeGreaterThan(40);
});

test("reads any mix of blocks like Marked does", () => {
  const parts =
    "a|b|-|=|#|>|*|1.|`|```|~~~|<div>|</div>|<!--|-->|[x]: y|[x]|---|===|:-:| | |  |    |\n|\n|\n|\n\n|\t|\\|_|**|~~|!|(|)|&amp;|me@a.co|http://a.co"
      .split("|")
      .concat("|", "|-|-|\n", "| a | b |\n");
  let seed = 7;
  const next = (below: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % below;
  };
  for (let round = 0; round < 3_000; round++) {
    let text = "";
    for (let length = 1 + next(24); length > 0; length--)
      text += parts[next(parts.length)];
    expectSame(text);
  }
});

test("a long list and many paragraphs take no seconds", () => {
  const list = Array.from({ length: 4_000 }, (_, i) => `- Item **${i}** here`);
  const paragraphs = Array.from({ length: 4_000 }, (_, i) => `Text ${i}.\n`);
  for (const text of [list.join("\n"), paragraphs.join("\n")]) {
    const start = performance.now();
    markdownTokens(text);
    renderOpen(text, 80, 40);
    expect(performance.now() - start).toBeLessThan(1_500);
  }
});
