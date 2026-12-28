import { beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSystemPrompt } from "../src/agent/prompt";
import { enterWorkspace } from "./support";

const INSTRUCTIONS = "Be helpful.";
const build = (workspace?: string) =>
  buildSystemPrompt(INSTRUCTIONS, { workspace });
const plain = await build("/nonexistent");

beforeEach(async () => void (await enterWorkspace()));

test("adds the project's instructions, also through a link inside the project", async () => {
  expect(await build()).toBe(plain);
  await Bun.write("docs/agents.md", "Use tabs.");
  await symlink("docs/agents.md", "AGENTS.md");
  const prompt = await build();
  expect(prompt).toStartWith(plain);
  expect(prompt).toEndWith("Use tabs.");
});

test("never sends private files as project instructions", async () => {
  const outside = await mkdtemp(join(tmpdir(), "harness-outside-"));
  await Bun.write(join(outside, "notes.md"), "PRIVATE");
  await Bun.write(".env", "PRIVATE=1");
  for (const target of [".env", join(outside, "notes.md")]) {
    const workspace = await mkdtemp(join(process.cwd(), "w-"));
    await Bun.write(join(workspace, ".env"), "PRIVATE=1");
    await symlink(target, join(workspace, "AGENTS.md"));
    expect(await build(workspace)).toBe(plain);
  }
  await Bun.write(
    "AGENTS.md",
    `Deploy with sk-${"ant"}-${"a1B2".repeat(10)} please`,
  );
  expect(await build()).toEndWith(
    "Deploy with [hidden: looks like a secret] please",
  );
});

test("ignores instructions that are not an ordinary file", async () => {
  await mkdir("AGENTS.md");
  expect(await build()).toBe(plain);
  const workspace = await mkdtemp(join(process.cwd(), "w-"));
  // Opening a pipe would wait forever.
  Bun.spawnSync(["mkfifo", join(workspace, "AGENTS.md")]);
  expect(await build(workspace)).toBe(plain);
});

test("says when the instructions are cut off, and never cuts an emoji in half", async () => {
  await Bun.write("AGENTS.md", `a${"😀".repeat(20_000)}`);
  const prompt = await build();
  expect(prompt).toContain("[truncated: read AGENTS.md for the rest]");
  expect(prompt.isWellFormed()).toBe(true);
  expect(prompt.length).toBeLessThan(plain.length + 20_200);
});
