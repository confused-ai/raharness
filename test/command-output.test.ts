import { expect, test } from "bun:test";
import { mkdir, readdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import {
  CapturedOutput,
  shareLimit,
  type OutputName,
} from "../src/tools/command-output";
import { builtInTools, MAX_TOOL_OUTPUT_CHARS, Toolbox } from "../src/tools";
import { enterWorkspace, executeTool } from "./support";

const token = `ghp_${"a1B2".repeat(9)}`;
const onMac = test.if(process.platform === "darwin");

function captured(texts: Iterable<string>, name: OutputName = "stdout") {
  const output = new CapturedOutput(name);
  for (const text of texts) output.add(text);
  return output;
}

const numbered = (count: number) =>
  Array.from({ length: count }, (_, index) => `line ${index + 1}\n`);

/** The file that a cut output names. */
const savedPath = (shown: string) =>
  shown.match(/\.harness\/output\/std(?:out|err)-\w+\.txt/)?.[0] ?? "";

test("an output that fits is shown as it is, and nothing is saved", async () => {
  const workspace = await enterWorkspace();
  const shown = await captured(["one\n", "two"]).show(100, workspace);
  expect(shown).toBe("one\ntwo");
  expect(await Bun.file(join(workspace, ".harness")).exists()).toBe(false);
});

test("a long output keeps its first and last lines and says where the rest is", async () => {
  const workspace = await enterWorkspace();
  const shown = await captured(numbered(5_000)).show(1_000, workspace);
  expect(shown.length).toBeLessThan(1_300);
  expect(shown).toStartWith("line 1\nline 2\n");
  expect(shown).toEndWith("line 4999\nline 5000\n");

  const [, from, to] = shown.match(/lines (\d+) to (\d+) are not shown/) ?? [];
  expect(shown).toContain(`line ${Number(from) - 1}\n[truncated:`);
  expect(shown).toContain(`]\nline ${Number(to) + 1}\n`);
  expect(shown).toContain(`with offset ${from}`);
  // More room for the end than for the start.
  expect(5_000 - Number(to)).toBeGreaterThan(2 * Number(from));

  const path = savedPath(shown);
  expect(await Bun.file(join(workspace, path)).text()).toBe(
    numbered(5_000).join(""),
  );
  // The model can follow the note.
  const rest = await executeTool(
    "read_file",
    { path, offset: Number(from) },
    5_000,
  );
  expect(rest).toStartWith(`line ${from}\n`);
});

test("one endless line is cut too", async () => {
  const workspace = await enterWorkspace();
  const shown = await captured(["a".repeat(9_999), "z"]).show(400, workspace);
  expect(shown).toContain("[truncated: 9,600 characters are not shown here.");
  expect(shown).toStartWith("a".repeat(100));
  expect(shown).toEndWith(`${"a".repeat(299)}z`);
});

test("an emoji is never cut in two", async () => {
  const workspace = await enterWorkspace();
  for (const limit of [101, 102, 103, 104]) {
    const shown = await captured(["😀".repeat(500)]).show(limit, workspace);
    expect(shown.isWellFormed()).toBe(true);
  }
});

test("a secret never shows in part, wherever the output is cut", async () => {
  const workspace = await enterWorkspace();
  const pieces = /ghp_|a1B2/;
  for (let before = 0; before < 160; before += 3) {
    const text = `${"x ".repeat(before)}${token}${" y".repeat(200)}`;
    const shown = await captured([text]).show(200, workspace);
    expect(shown).not.toMatch(pieces);
    const reversed = `${"y ".repeat(200)}${token}${" x".repeat(before)}`;
    expect(await captured([reversed]).show(200, workspace)).not.toMatch(pieces);
  }
  const text = `${token}\n${numbered(500).join("")}`;
  const shown = await captured([text]).show(200, workspace);
  const saved = await Bun.file(join(workspace, savedPath(shown))).text();
  expect(saved).not.toMatch(pieces);
  expect(saved).toContain("line 250\n");
});

test("a huge output takes little memory, and the end is still right", async () => {
  const workspace = await enterWorkspace();
  const output = new CapturedOutput("stdout");
  const block = `${"0123456789".repeat(6)}abc\n`.repeat(1_000);
  for (let count = 0; count < 1_000; count++) output.add(block);
  output.add(`token ${token}\nlast line\n`);
  expect(output.length).toBeGreaterThan(64_000_000);
  // What it holds, whatever the size of the output.
  expect(JSON.stringify(output).length).toBeLessThan(5_300_000);

  const shown = await output.show(12_000, workspace);
  expect(shown.length).toBeLessThan(12_300);
  expect(shown).toContain("The first 5 MB is in .harness/output/stdout-");
  expect(shown).toMatch(/lines \d+ to 999\d{3} are not shown/);
  expect(shown).toEndWith("token [hidden: looks like a secret]\nlast line\n");
});

test("only the newest files are kept, and other files are left alone", async () => {
  const workspace = await enterWorkspace();
  const folder = join(workspace, ".harness/output");
  await mkdir(folder, { recursive: true });
  await Bun.write(join(folder, "notes.txt"), "mine");
  let last = "";
  for (let count = 0; count < 25; count++)
    last = await captured(numbered(100)).show(100, workspace);
  const names = await readdir(folder);
  expect(names).toHaveLength(21);
  expect(names).toContain("notes.txt");
  expect(await Bun.file(join(workspace, savedPath(last))).exists()).toBe(true);
});

test("nothing is saved through a link that a command put there", async () => {
  const workspace = await enterWorkspace();
  const outside = join(workspace, "outside");
  await mkdir(outside);
  await mkdir(join(workspace, ".harness"));
  await symlink(outside, join(workspace, ".harness/output"));
  const shown = await captured(numbered(100)).show(100, workspace);
  expect(shown).toContain("are not shown here.]");
  expect(await readdir(outside)).toEqual([]);
});

test("both outputs share the room, and neither pushes out the other", () => {
  expect(shareLimit(12_000, 1e9, 1e9)).toEqual({
    stdout: 8_000,
    stderr: 4_000,
  });
  expect(shareLimit(12_000, 1e9, 10)).toEqual({ stdout: 11_990, stderr: 10 });
  expect(shareLimit(12_000, 10, 1e9)).toEqual({ stdout: 10, stderr: 11_990 });
  expect(shareLimit(12_000, 0, 0)).toEqual({ stdout: 12_000, stderr: 0 });
});

onMac("the error at the end of a long build is shown", async () => {
  await enterWorkspace();
  const output = await executeTool(
    "run_command",
    {
      command:
        "for i in $(seq 1 5000); do echo compiling file $i; done; echo 'error: it broke in a.ts:7'; exit 1",
    },
    20_000,
  );
  expect(output).toStartWith("exit code: 1\nstdout:\ncompiling file 1\n");
  expect(output).toContain("compiling file 5000\nerror: it broke in a.ts:7\n");
  expect(output.length).toBeLessThan(MAX_TOOL_OUTPUT_CHARS + 400);
});

test("tools keep to the room that the model has", async () => {
  const workspace = await enterWorkspace();
  await Bun.write(join(workspace, "a.txt"), numbered(2_000).join(""));
  const context = { timeoutMs: 20_000, maxOutputChars: 2_000 };
  const toolbox = new Toolbox(builtInTools);
  const calls: [string, object][] = [
    ["read_file", { path: "a.txt" }],
    ["search_files", { pattern: "line", max_results: 200 }],
  ];
  if (process.platform === "darwin")
    calls.push(["run_command", { command: "cat a.txt" }]);
  for (const [name, input] of calls) {
    const output = await toolbox.execute(name, input, context);
    expect(output).toContain("[truncated");
    expect(output.length).toBeLessThan(2_300);
  }
});
