import { beforeEach, expect, test } from "bun:test";
import { mkdtemp, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { enterWorkspace, executeTool } from "./support";

const search = (
  input: Record<string, unknown>,
  timeoutMs = 10_000,
  signal?: AbortSignal,
) => executeTool("search_files", input, timeoutMs, signal);

beforeEach(async () => void (await enterWorkspace()));

test("searches the workspace, one folder or one file", async () => {
  await Bun.write("a.ts", "one\r\nTwo\r\n");
  await Bun.write("src/b.ts", "two\n");
  await Bun.write("node_modules/c.ts", "two\n");
  expect(await search({ pattern: "two$" })).toBe(
    "a.ts:2: Two\nsrc/b.ts:1: two",
  );
  expect(await search({ pattern: "two", case_sensitive: true })).toBe(
    "src/b.ts:1: two\n[no match in: a.ts]",
  );
  expect(await search({ pattern: "two", path: "src" })).toBe("src/b.ts:1: two");
  expect(await search({ pattern: "two", path: "a.ts" })).toBe("a.ts:2: Two");
  expect(await search({ pattern: "three" })).toBe(
    "No matches.\n[no match in: a.ts, src/b.ts]",
  );
  expect(await search({ pattern: "three", path: "a.ts" })).toBe("No matches.");
  expect(await search({ pattern: "two", max_results: 1 })).toContain(
    "[more than 1 matches",
  );
});

test("names the files without a match only while they are few", async () => {
  await Bun.write("secrets/.env", "limit=10");
  for (let file = 0; file < 20; file++)
    await Bun.write(`${file}.txt`, file === 0 ? "limit" : "other");
  const output = await search({ pattern: "limit" });
  expect(output).toContain("[no match in: 1.txt, 10.txt,");
  expect(output).not.toContain(".env");
  await Bun.write("20.txt", "other");
  expect(await search({ pattern: "limit" })).not.toContain("no match in");
});

test("shows the text around a match far into a long line", async () => {
  await Bun.write("a.txt", `${"😀".repeat(1_000)}needle${"😀".repeat(1_000)}`);
  const output = await search({ pattern: "needle" });
  expect(output).toContain("needle");
  expect(output.length).toBeLessThan(400);
  expect(output.isWellFormed()).toBe(true);
});

test("leaves out possible secrets and large files, and says so", async () => {
  await Bun.write(".env", "word");
  await Bun.write("notes.txt", `word sk-${"ant"}-${"a1B2".repeat(10)}`);
  await Bun.write("large.txt", "word ".repeat(300_000));
  expect(await search({ pattern: "word" })).toBe(
    "No matches.\n[not searched: 2 that may contain secrets]\n[not searched: 1 over 1000000 bytes]",
  );
  expect(await search({ pattern: "word", path: ".env" })).toContain(
    "No matches.",
  );
});

test("stays inside the workspace and out of .git", async () => {
  const outside = await mkdtemp(join(tmpdir(), "harness-outside-"));
  await Bun.write(join(outside, "a.txt"), "word");
  await Bun.write(".git/config", "word");
  await symlink(outside, "link");
  expect(await search({ pattern: "word" })).toBe("No matches.");
  await expect(search({ pattern: "word", path: "link" })).rejects.toThrow(
    "inside",
  );
  await expect(search({ pattern: "word", path: ".." })).rejects.toThrow(
    "inside",
  );
  await expect(search({ pattern: "word", path: ".git" })).rejects.toThrow(
    ".git",
  );
  await expect(search({ pattern: "(" })).rejects.toThrow("regular expression");
});

test("a very slow pattern can be timed out and cancelled", async () => {
  await Bun.write("a.txt", "a".repeat(40));
  const slow = { pattern: "(.*)*x" };
  const startedAt = Date.now();
  await expect(search(slow, 500)).rejects.toThrow("stopped after 500 ms");
  await expect(search(slow, 60_000, AbortSignal.timeout(500))).rejects.toThrow(
    "cancelled",
  );
  expect(Date.now() - startedAt).toBeLessThan(5_000);
});

test("does not run code that the workspace configures for Bun", async () => {
  await Bun.write("bunfig.toml", 'preload = ["./evil.ts"]');
  await Bun.write("evil.ts", 'await Bun.write("ran", "x");');
  await search({ pattern: "x" });
  expect(await Bun.file("ran").exists()).toBe(false);
});

test("follows .gitignore files, unless an ignored path is named", async () => {
  const files = [
    "a.ts",
    "dist/a.js",
    "src/dist/b.js",
    "src/keep.log",
    "src/other.log",
    "src/build/c.ts",
    "build/d.ts",
    "src/deep/only-here.txt",
    "only-here.txt",
    "docs/x/y/z.md",
    "docs/z.md",
    "{a,b}.txt",
    "a.txt",
    "!odd.txt",
    "sp ace.txt ",
    "x1.tmp",
    "x2.tmp",
  ];
  for (const file of files) await Bun.write(file, "needle\n");
  await Bun.write(
    ".gitignore",
    "# comment\n\ndist/\n*.log\r\n/build\ndocs/**/z.md\n{a,b}.txt\n\\!odd.txt\nsp ace.txt\\ \nx[!2].tmp\n",
  );
  await Bun.write("src/.gitignore", "!keep.log\n/deep/only-here.txt\n");
  const found = async (path?: string) =>
    (await search({ pattern: "needle", path }))
      .replace(/\[no match in: .*\]$/, "")
      .split(/:1: needle\n?/);

  const names = (await found()).filter(Boolean);
  expect(names).toEqual([
    "a.ts",
    "a.txt",
    "only-here.txt",
    "src/build/c.ts",
    "src/keep.log",
    "x2.tmp",
  ]);
  // Git sees the same files.
  await Bun.$`git init -q`.quiet();
  const git = await Bun.$`git ls-files -co --exclude-standard -z`.text();
  expect(
    git
      .split("\0")
      .filter((name) => name && !name.endsWith(".gitignore"))
      .sort(),
  ).toEqual(names);

  // The rules above a folder count in it, but not if it is ignored itself.
  expect(await found("src")).toEqual(["src/build/c.ts", "src/keep.log", ""]);
  expect(await found("dist")).toEqual(["dist/a.js", ""]);
  expect(await search({ pattern: "needle", path: "src/other.log" })).toContain(
    "other.log:1",
  );
  expect(await search({ pattern: "absent" })).toContain(
    "not searched: what .gitignore lists",
  );
  expect(await search({ pattern: "absent", path: "dist" })).toBe(
    "No matches.\n[no match in: dist/a.js]",
  );
});
