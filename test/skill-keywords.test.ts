import { beforeEach, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { loadSkills, type Skill } from "../src/skills/load";
import { matchingSkills } from "../src/skills/match";
import { TUNED, UNSEEN } from "./skill-messages";
import { enterWorkspace } from "./support";

let builtIn: Skill[];

beforeEach(async () => {
  await enterWorkspace();
  const folder = join(import.meta.dir, "../src/skills/built-in");
  builtIn = (await loadSkills(folder, "built in")).skills;
});

const hintsFor = (message: string): string[] =>
  matchingSkills(message, builtIn).map(({ name }) => name);

test("every built-in skill has keywords, which models do not see", () => {
  for (const { name, keywords, description, instructions } of builtIn) {
    expect([name, keywords?.length ?? 0]).not.toEqual([name, 0]);
    expect(description + instructions).not.toContain(keywords!.join(", "));
  }
});

test("a keyword finds its skill, but not in the name of something in code", () => {
  expect(hintsFor("make an invoice for Acme, 3 days at 500 euros")[0]).toBe(
    "invoices",
  );
  expect(hintsFor("the Invoice class throws when the total is zero")).toEqual(
    [],
  );
});

/** Shares of messages where the first hint is right, and that get a wrong one. */
function measure(messages: typeof UNSEEN): { right: number; wrong: number } {
  const fitting = messages.filter(
    ([, skills]) => skills.length > 0 && !skills.includes("none"),
  );
  const others = messages.filter(([, skills]) => skills.length === 0);
  const right = fitting.filter(([message, skills]) =>
    skills.includes(hintsFor(message)[0]!),
  );
  const wrong = others.filter(([message]) => hintsFor(message).length > 0);
  return {
    right: right.length / fitting.length,
    wrong: wrong.length / others.length,
  };
}

test("messages like those that the rules were made for get the right skill", () => {
  // Measured: 99% and 5%.
  const { right, wrong } = measure(TUNED);
  expect(right).toBeGreaterThanOrEqual(0.95);
  expect(wrong).toBeLessThanOrEqual(0.07);
});

test("few new messages get a wrong skill, and most the right one", () => {
  // Measured: 74% and 12%. The goals are 90% and 5%.
  const { right, wrong } = measure(UNSEEN);
  expect(right).toBeGreaterThanOrEqual(0.72);
  expect(wrong).toBeLessThanOrEqual(0.14);
});

test("keywords of the user's own skills count, and bad ones do no harm", async () => {
  for (const [name, metadata] of [
    ["good", 'metadata:\n  keywords: "sourdough, , feed the starter"'],
    ["number", "metadata:\n  keywords: 7"],
    ["list", "metadata: [a, b]"],
    ["none", "metadata:\n  author: someone"],
  ]) {
    await mkdir(join("skills", name!), { recursive: true });
    await Bun.write(
      join("skills", name!, "SKILL.md"),
      `---\ndescription: Something about ${name}.\n${metadata}\n---\n\nSteps.\n`,
    );
  }
  const { skills } = await loadSkills("skills", "your own");
  expect(skills.map(({ name }) => name).sort()).toEqual([
    "good",
    "list",
    "none",
    "number",
  ]);
  const good = skills.find(({ name }) => name === "good")!;
  expect(good.keywords).toEqual(["sourdough", "feed the starter"]);
  const found = (message: string) =>
    matchingSkills(message, skills).map(({ name }) => name);
  expect(found("when should I feed the starter?")).toEqual(["good"]);
  expect(found("feed the cat")).toEqual([]);
});
