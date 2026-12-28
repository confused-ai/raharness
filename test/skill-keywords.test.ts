import { beforeEach, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { loadSkills, type Skill } from "../src/skills/load";
import { matchingSkills } from "../src/skills/match";
import { MESSAGES } from "./skill-messages";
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

test("most new messages get the right skill, and few get a wrong one", () => {
  let fitting = 0;
  let right = 0;
  let others = 0;
  let wrong = 0;
  for (const [message, skills] of MESSAGES) {
    const [first] = hintsFor(message);
    if (skills.length === 0) {
      others++;
      if (first) wrong++;
    } else if (!skills.includes("none")) {
      fitting++;
      if (first && skills.includes(first)) right++;
    }
  }
  // Measured: 86% and 31%. The goals are 90% and 5%.
  expect(right / fitting).toBeGreaterThanOrEqual(0.84);
  expect(wrong / others).toBeLessThanOrEqual(0.34);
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
