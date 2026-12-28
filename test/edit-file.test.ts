import { beforeEach, expect, test } from "bun:test";
import { chmod, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { runAgentTurn } from "../src/agent/turn";
import { newConversation } from "../src/agent/history";
import { Toolbox, builtInTools } from "../src/tools";
import { KnownFiles } from "../src/tools/known-files";
import { editText } from "../src/tools/text-edit";
import { syntaxNote } from "../src/tools/syntax";
import {
  enterWorkspace,
  filesRead,
  startModel,
  stop,
  textBlock,
  toolBlock,
} from "./support";

const tools = new Toolbox(builtInTools);
let files: KnownFiles;

const run = (name: string, input: unknown): Promise<string> =>
  tools.execute(name, input, { timeoutMs: 10_000, files });
const ask = (name: string, input: unknown): Promise<string | undefined> =>
  tools.approvalReason(name, input, { files });
const replace = (path: string, old_text: string, new_text: string) =>
  run("edit_file", { path, old_text, new_text });
const textOf = (path: string): Promise<string> => Bun.file(path).text();

beforeEach(async () => {
  await enterWorkspace();
  files = new KnownFiles();
});

const edited = (text: string, oldText: string, newText: string) =>
  editText(text, { oldText, newText });

test("white space that differs is ignored, step by step, and said", () => {
  expect(edited("a  \nb\n", "a\nb\n", "c\n")).toEqual({
    text: "c\n",
    count: 1,
    ignored: "spaces at the end of lines",
  });
  expect(edited("a\r\nb\r\nc\r\n", "a\nb", "x\ny")).toEqual({
    text: "x\r\ny\r\nc\r\n",
    count: 1,
    ignored: "the line endings",
  });
  // The new lines get the indentation of the file, and keep their own steps.
  expect(
    edited(
      "class A {\n    f() {\n        return 1;\n    }\n}\n",
      "f() {\n    return 1;\n}",
      "f() {\n    if (x)\n        return 2;\n\n    return 1;\n}",
    ),
  ).toEqual({
    text: "class A {\n    f() {\n        if (x)\n            return 2;\n\n        return 1;\n    }\n}\n",
    count: 1,
    ignored: "the indentation",
  });
  // An exact match wins, even if others are like it.
  expect(edited("  a\na\n  a\n", "\na\n", "\nb\n").text).toBe("  a\nb\n  a\n");
});

test("a first line with another indentation is still found", () => {
  const file = 'test("a", () => {\n  one();\n  two();\n});\n';
  expect(
    edited(
      file,
      '  test("a", () => {\n  one();',
      '  test("b", () => {\n  three();',
    ),
  ).toEqual({
    text: 'test("b", () => {\n  three();\n  two();\n});\n',
    count: 1,
    ignored: "the indentation of the first line",
  });
  // Where the new first line belongs is not clear.
  expect(() =>
    edited(file, '  test("a", () => {\n  one();', "x();\n  one();"),
  ).toThrow("not found");
});

test("spaces inside a line may differ, and those of the file stay", () => {
  const change = (text: string, oldText: string, newText: string) =>
    edited(text, oldText, newText).text;
  const file = '{\n  "max": 10,\n  "wait": 10\n}\n';
  expect(edited(file, '"max":10,', '"max":25,')).toEqual({
    text: '{\n  "max": 25,\n  "wait": 10\n}\n',
    count: 1,
    ignored: "the spaces inside the line",
  });
  expect(change(file, '"max":10', '"most":10')).toContain('  "most": 10,\n');
  expect(change("a = 1\n", "a=1", "a=1 // one")).toBe("a = 1 // one\n");
  expect(change("f( a )\n", "f(a)", "f(a, b)")).toBe("f( a, b )\n");
  expect(change("f( a, b )\n", "f(a, b)", "f(a)")).toBe("f( a )\n");
  expect(change("a: x  y z;\n", "a:x y z", "a:x z")).toBe("a: x z;\n");
  expect(change("  a = 1;\n", "a=1;", "let a=1;")).toBe("  let a = 1;\n");
  expect(change("a = 1;\n", "a=1;", "")).toBe("\n");
  expect(change("cost: $1.50 (net)\n", "cost:$1.50", "cost:$2.75")).toBe(
    "cost: $2.75 (net)\n",
  );
});

test("other spaces are only ignored where nothing else could be meant", () => {
  // In two places, in a longer number, and between two words.
  for (const [text, oldText, newText] of [
    ["a: 1\na:  1\n", "a:1", "a:2"],
    ["a: 10\n", "a:1", "a:2"],
    ["ba: 1\n", "a:1", "a:2"],
    ["re turn\n", "return", "x"],
    // Here the spaces themselves should change.
    ["a: 1\n", "a:1", "a:  1"],
    ["a: 1\n", "a:1", "a:1\nb:2"],
  ])
    expect(() => edited(text, oldText, newText)).toThrow("not found");
});

test("an edit is never a guess", () => {
  expect(() => edited("  x()\n    x()\n", "x() ", "y()")).toThrow(
    "it is there 2 times (lines 1, 2)",
  );
  expect(() =>
    editText("  x()\n    x()\n", {
      oldText: "\tx()",
      newText: "y()",
      replaceAll: true,
    }),
  ).toThrow("2 times");
  // Different steps between the lines are a different text.
  expect(() => edited("if a:\n    b\nc\n", "if a:\nb", "d")).toThrow(
    "not found",
  );
  // Nobody knows where a new line with less indentation belongs.
  expect(() => edited("    a\n    b\n", "  a\n  b", "a\n  b")).toThrow(
    "not found",
  );
  expect(() => edited("a\na\na\n", "a", "b")).toThrow(
    "occurs 3 times (lines 1, 2, 3)",
  );
  expect(() => edited("a".repeat(50), "a", "b")).toThrow("and 40 more");
  expect(() => edited("a", "a", "a")).toThrow("are the same");
  expect(() => edited("    a\n", "  a", "  a ")).not.toThrow();
});

test("a text that is not there is answered with the closest lines", () => {
  const file =
    "const limit = 10;\n\nfunction load(name: string, limit: number) {\n  return open(name).slice(0, limit);\n}\n";
  expect(() =>
    edited(
      file,
      "function load(name: string) {\n  return open(name).slice(0, limit);\n}",
      "x",
    ),
  ).toThrow(
    "The closest is on lines 3 to 5:\nfunction load(name: string, limit: number) {\n  return open(name).slice(0, limit);\n}",
  );
  expect(() => edited(file, "function load(name, limit) {", "x")).toThrow(
    "The closest is on line 3:\nfunction load(name: string, limit: number) {",
  );
  expect(() => edited(file, "nothing like this", "x")).toThrow(
    "no line of the file is like it",
  );
  expect(() => edited("", "a", "b")).toThrow("no line of the file is like it");
});

test("looking without the spaces stays fast in a file of one line", () => {
  const started = performance.now();
  expect(() =>
    edited("( a, ".repeat(300_000), `${"(a,".repeat(300)}b`, "x"),
  ).toThrow("not found");
  expect(performance.now() - started).toBeLessThan(3_000);
});

test("matching a long text in a large file stays fast", () => {
  const file = "    same line\n".repeat(20_000);
  const wanted = "  same line\n".repeat(400) + "  other\n";
  const started = performance.now();
  expect(() => edited(file, wanted, "x")).toThrow("not found");
  expect(performance.now() - started).toBeLessThan(3_000);
});

test("a file is only changed in the version that the model has read", async () => {
  await Bun.write("a.txt", "one two");
  expect(replace("a.txt", "one", "1")).rejects.toThrow("have not read a.txt");
  expect(run("write_file", { path: "a.txt", content: "" })).rejects.toThrow(
    "have not read a.txt",
  );
  await run("read_file", { path: "a.txt" });
  // The harness's own changes are known, so edits can follow each other.
  await replace("a.txt", "one", "1");
  await replace("a.txt", "two", "2");
  await run("run_command", { command: "echo 1 2 3 > a.txt" });
  expect(replace("a.txt", "1", "one")).rejects.toThrow("not the same any more");
  expect(run("write_file", { path: "a.txt", content: "" })).rejects.toThrow(
    "not the same any more",
  );
  expect(await textOf("a.txt")).toBe("1 2 3\n");
  await run("read_file", { path: "a.txt" });
  await run("write_file", { path: "a.txt", content: "new" });
  await replace("a.txt", "new", "newer");
  expect(await textOf("a.txt")).toBe("newer");
  // New and empty files have nothing to lose.
  await run("write_file", { path: "new/b.txt", content: "" });
  await run("write_file", { path: "new/b.txt", content: "b" });
});

test("lines that a search has shown can be changed, but not the whole file", async () => {
  await Bun.write("a.txt", "one\ntwo\n");
  await Bun.write("b.txt", "two\n");
  await run("search_files", { pattern: "one" });
  await replace("a.txt", "one", "1");
  // The rest of the file is still unknown, also after a change.
  const rewrite = { path: "a.txt", content: "new" };
  expect(run("write_file", rewrite)).rejects.toThrow("have not read a.txt");
  await replace("a.txt", "1", "one");
  // This file had no match.
  expect(replace("b.txt", "two", "2")).rejects.toThrow("have not read b.txt");

  await Bun.write("a.txt", "one\nthree\n");
  expect(replace("a.txt", "one", "1")).rejects.toThrow("not the same any more");
  await run("search_files", { pattern: "ONE" });
  await replace("a.txt", "one", "1");
  expect(await textOf("a.txt")).toBe("1\nthree\n");

  // What was read is an older version, of which a search has shown the change.
  await run("read_file", { path: "b.txt" });
  await Bun.write("b.txt", "two\nnew\n");
  await run("search_files", { pattern: "two" });
  await replace("b.txt", "two", "2");
  expect(run("write_file", { ...rewrite, path: "b.txt" })).rejects.toThrow(
    "not the same any more",
  );
});

test("a match that was cut out of the result was not shown", async () => {
  const line = "x".repeat(200);
  // The last name is also the end of the first one, which is shown.
  const names = Array.from({ length: 30 }, (_, i) => `f${i + 10}.txt`);
  names.splice(0, 0, "a-f25b.txt");
  names.push("f25b.txt");
  for (const name of names) await Bun.write(name, `${line}\n`);
  const shown = await tools.execute(
    "search_files",
    { pattern: "x" },
    { timeoutMs: 10_000, files, maxOutputChars: 2_000 },
  );
  const isShown = (name: string) => `\n${shown}`.includes(`\n${name}:`);
  expect(isShown("a-f25b.txt")).toBe(true);
  expect(isShown("f25b.txt")).toBe(false);
  for (const name of names) {
    const edit = ask("edit_file", { path: name, old_text: line, new_text: "" });
    if (isShown(name)) await edit;
    else expect(edit).rejects.toThrow("have not read");
  }
});

test("nobody is asked about a change that cannot be made", async () => {
  await Bun.write("a.txt", "one");
  const edit = { path: "a.txt", old_text: "two", new_text: "2" };
  expect(ask("edit_file", edit)).rejects.toThrow("have not read");
  expect(ask("write_file", { path: "a.txt", content: "" })).rejects.toThrow(
    "have not read",
  );
  await run("read_file", { path: "a.txt" });
  expect(ask("edit_file", edit)).rejects.toThrow("not found");
  expect(await ask("edit_file", { ...edit, old_text: "one" })).toBe(
    "Changes this file.",
  );
});

test("an attached file is known if all of it was sent", async () => {
  await Bun.write("a.txt", "one");
  await Bun.write("b.txt", "one, two");
  await files.sawAttached([
    { label: "a.txt", path: "a.txt", text: "one" },
    { label: "b.txt", path: "b.txt", text: "one" },
    { label: "gone.txt", path: "gone.txt", text: "one" },
  ]);
  await replace("a.txt", "one", "1");
  expect(replace("b.txt", "one", "1")).rejects.toThrow("have not read");
});

test("after failed edits of a short file, writing all of it is suggested", async () => {
  await Bun.write("a.txt", "one\n");
  await Bun.write("long.txt", "one\n".repeat(200));
  files = await filesRead("a.txt", "long.txt");
  const messages: string[] = [];
  for (const path of ["a.txt", "a.txt", "long.txt", "long.txt"])
    messages.push(await replace(path, "two", "2").catch((e) => e.message));
  expect(messages.map((text) => text.includes("write_file"))).toEqual([
    false,
    true,
    false,
    false,
  ]);
  // One that works starts the count again.
  await replace("a.txt", "one", "1");
  expect(replace("a.txt", "two", "2")).rejects.not.toThrow("write_file");
});

test("shows what changed, without secrets", async () => {
  const key = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
  await Bun.write("a.txt", `a\nb\nkey = "${key}"\nd\n`);
  files = await filesRead("a.txt");
  expect(await replace("a.txt", "b\n", "B\nB2\n")).toBe(
    "Replaced 1 occurrence.\n-2: b\n+2: B\n+3: B2",
  );
  const result = await replace("a.txt", "key =", "secret =");
  expect(result).toContain("+4: secret =");
  expect(result).not.toContain(key);
  const missing = await replace("a.txt", `other = "x"\nd`, "x").catch(
    (error) => error.message,
  );
  expect(missing).toContain("The closest is on");
  expect(missing).not.toContain(key);
});

test("a write is complete or not there, and keeps the permissions", async () => {
  await Bun.write("run.sh", "echo 1\n");
  await chmod("run.sh", 0o755);
  files = await filesRead("run.sh");
  await replace("run.sh", "1", "2");
  expect((await stat("run.sh")).mode & 0o777).toBe(0o755);
  await chmod("run.sh", 0o444);
  expect(replace("run.sh", "2", "3")).rejects.toThrow();
  expect(await textOf("run.sh")).toBe("echo 2\n");
  // No draft stays behind.
  expect((await readdir(".")).filter((name) => name.endsWith(".tmp"))).toEqual(
    [],
  );
});

test("a file keeps the name it has on the disk", async () => {
  await Bun.write("Readme.md", "one");
  if (!(await Bun.file("README.md").exists())) return;
  await run("read_file", { path: "README.md" });
  await replace("readme.MD", "one", "two");
  expect(await readdir(".")).toContain("Readme.md");
  expect(await textOf("Readme.md")).toBe("two");
});

test("says when a file does not parse after a change", async () => {
  await Bun.write("a.ts", "const a = { b: 1 };\n");
  files = await filesRead("a.ts");
  expect(await replace("a.ts", "1 }", "1")).toContain(
    "The change was made, but the file does not parse now: line 1:",
  );
  expect(await replace("a.ts", "const", "let")).toContain(
    "still does not parse",
  );
  expect(await replace("a.ts", "1;", "1 };")).not.toContain("parse");
  expect(
    await run("write_file", { path: "b.json", content: '{"a": 1' }),
  ).toContain("does not parse now");
});

test("only what surely is a mistake counts as one", () => {
  const fine = {
    "a.json": '{\n  // Comments are common.\n  "a": 1,\n}',
    "a.tsx": "export const A = () => <b>{1 as number}</b>;",
    "a.js": "export const a = <b/>; @dec class B {}",
    "a.ts":
      "enum A { B }\nabstract class C<T> { constructor(private a: T) {} }",
    "chart.yaml": "a: {{ .Values.a }}\n{{- if .b }}\nb: 1\n{{- end }}\n",
    "ci.yml": "a: !reference [b, c]\n---\nb: ${{ x }}\n",
    "a.py": "def (",
    "a.txt": "{",
  };
  for (const [path, text] of Object.entries(fine))
    expect([path, syntaxNote(path, undefined, text)]).toEqual([
      path,
      undefined,
    ]);
  expect(syntaxNote("a.yaml", undefined, "a: [1, 2\nb: 3")).toContain("parse");
});

test("checking a file never runs code of the project", async () => {
  await Bun.write(
    "macro.ts",
    `import { writeFileSync } from "node:fs";\nexport function run() { writeFileSync("ran.txt", "x"); return 1; }\n`,
  );
  const imports = [
    `import { run } from "./macro.ts" with { type: "macro" };`,
    `import { run } from "macro:./macro.ts";`,
    `import { run } from "./macro.ts" assert { type: "macro" };`,
  ];
  for (const [index, line] of imports.entries())
    expect(
      await run("write_file", {
        path: `use${index}.ts`,
        content: `${line}\nexport const a = run();\nrun\`x\`;\n`,
      }),
    ).toBe("File written.");
  expect(await Bun.file("ran.txt").exists()).toBe(false);
});

test("says when a rewritten file has lost most of its lines", async () => {
  await Bun.write("a.txt", "line\n".repeat(40));
  files = await filesRead("a.txt");
  expect(
    await run("write_file", {
      path: "a.txt",
      content: "line\n// ... the rest stays the same\n",
    }),
  ).toContain("had 40 lines, and now it has 2");
});

test("the harness's own settings stay closed, even before they exist", async () => {
  const source = join(import.meta.dir, "../src/tools/workspace-paths");
  const script = `
    import { resolveWritePath } from ${JSON.stringify(source)};
    for (const path of [".raharness/new/a.json", ".Raharness/a.json", "new/a"])
      console.log(await resolveWritePath(path).catch((error) => error.message));
  `;
  const home = process.cwd();
  const { stdout } = Bun.spawnSync([process.execPath, "-e", script], {
    env: { ...process.env, HOME: home },
  });
  const refused = "The harness's own settings cannot be changed by tools.";
  expect(stdout.toString().trim().split("\n")).toEqual([
    refused,
    refused,
    join(home, "new/a"),
  ]);
});

test("a turn keeps its versions of files, also from its attachments", async () => {
  await Bun.write("a.txt", "one");
  await Bun.write("b.txt", "one");
  const edit = (path: string, index: number) =>
    toolBlock("edit_file", { path, old_text: "one", new_text: "1" }, index);
  using model = startModel([
    [edit("a.txt", 0) + edit("b.txt", 1) + stop("tool_use")],
    [toolBlock("read_file", { path: "b.txt" }) + stop("tool_use")],
    [edit("b.txt", 0) + stop("tool_use")],
    [textBlock("done") + stop("end_turn")],
  ]);
  const { conversation } = await runAgentTurn(
    model.config(),
    newConversation(),
    "go",
    {
      attachments: [{ label: "a.txt", path: "a.txt", text: "one" }],
      approveTool: async () => true,
    },
  );
  const errors = conversation.messages.flatMap(({ role, content }) =>
    role === "user" && typeof content !== "string"
      ? content.flatMap((block) =>
          block.type === "tool_result" ? [Boolean(block.is_error)] : [],
        )
      : [],
  );
  expect(errors).toEqual([false, true, false, false]);
  expect(await textOf("b.txt")).toBe("1");
});
