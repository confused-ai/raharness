import { beforeEach, expect, test } from "bun:test";
import { mkdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withoutLabels } from "../src/cli/attachments";
import { PasteFilter } from "../src/cli/paste-filter";
import { draftOf, move } from "../src/cli/terminal/editor";
import { highlight } from "../src/cli/terminal/highlight";
import { renderOpen } from "../src/cli/terminal/markdown";
import { commandOutput } from "../src/cli/terminal/tool-text";
import { readResult } from "../src/checks/failures";
import { markdownTable } from "../src/documents/markdown-table";
import { taskKey } from "../src/knowledge/intent";
import { commonWords, rank } from "../src/matching";
import { findWrittenCalls } from "../src/model/text-calls";
import { findProtectedPaths } from "../src/sandbox/protected-paths";
import { hideSecrets } from "../src/secrets";
import { rankCode, readCode } from "../src/tools/code-map";
import { filesIn } from "../src/tools/files";
import { IgnoreRules } from "../src/tools/ignored";
import { editText } from "../src/tools/text-edit";
import { enterWorkspace } from "./support";

/**
 * Far more than any of these needs, also on a slow computer. With an algorithm
 * whose time grows with the square of the input, they need many times as much.
 */
const LIMIT_MS = 1_500;
const LONG = 60_000;

beforeEach(enterWorkspace);

async function expectFast(work: () => unknown): Promise<void> {
  const start = performance.now();
  await work();
  expect(performance.now() - start).toBeLessThan(LIMIT_MS);
}

const NEWLINES = "\n".repeat(LONG);
const LETTERS = "a".repeat(LONG);

test.each<[string, () => unknown]>([
  ["a long pasted key as a task", () => taskKey(LETTERS)],
  ["a task that ends in dots", () => taskKey(`${".".repeat(LONG)}a`)],
  ["labels in a long message", () => withoutLabels(LETTERS)],
  [
    "a paste with many empty lines",
    () => new PasteFilter().label(`${NEWLINES}a`),
  ],
  ["a word to delete", () => move(draftOf(`${LETTERS} b`), "wordLeft")],
  ["one long word of code", () => highlight(LETTERS, "ruby")],
  [
    "a command that prints empty lines",
    () => commandOutput(`exit code: 0\nstdout:\n${NEWLINES}a`),
  ],
  [
    "a check that prints empty lines",
    () =>
      readResult("test", {
        exitCode: 1,
        timedOut: false,
        printed: `${NEWLINES}a`,
      }),
  ],
  [
    "a model that repeats empty lines",
    () => findWrittenCalls("```" + NEWLINES, () => true),
  ],
  ["secrets in one long line", () => hideSecrets(LETTERS)],
  ["cells with many spaces", () => markdownTable([[" ".repeat(LONG) + "a"]])],
  [
    "code without semicolons",
    () => readCode("a.ts", "export function abc() {}\n".repeat(15_000)),
  ],
  ["code with many empty lines", () => readCode("a.py", `${NEWLINES}a`)],
])("stays fast: %s", async (_, work) => {
  await expectFast(work);
});

test("spaces in a .gitignore cannot take minutes, and mean the same", async () => {
  await writeFile(".gitignore", `${" ".repeat(LONG)}a\nb  \nc\\  \n`);
  await mkdir(".git");
  const none = await IgnoreRules.above(process.cwd());
  let rules = none;
  await expectFast(async () => {
    rules = await none.in(process.cwd());
  });
  const ignored = (name: string) =>
    rules.ignores(join(process.cwd(), name), false);
  expect(ignored("b")).toBe(true);
  expect(ignored("c ")).toBe(true);
  expect(ignored("c")).toBe(false);
});

test("a table can have more rows than a call can have arguments", () => {
  const table = markdownTable(Array.from({ length: 700_000 }, () => ["a"]));
  expect(table.startsWith("| a |\n| --- |\n| a |")).toBe(true);
});

test("maps code in which thousands of files define and use the same name", async () => {
  const files = Array.from({ length: 6_000 }, (_, index) =>
    readCode(
      `f${index}.py`,
      index % 2
        ? "class Handler:\n  pass\n"
        : `from h import Handler\nclass Own${index}:\n  pass\nHandler()\n`,
    ),
  ).filter((file) => file !== undefined);
  let first = "";
  await expectFast(() => {
    first = rankCode(files)[0].definition.name;
  });
  expect(first).toBe("Handler");
});

test("shows the closest place in a file of thousands of equal lines", async () => {
  const same = Array.from({ length: 20_000 }, () => "  return value;");
  const file = [...same, "the one line", ...same].join("\n");
  const oldText = ["the one line", ...same.slice(0, 2_000), "gone"].join("\n");
  await expectFast(() =>
    expect(() => editText(file, { oldText, newText: "" })).toThrow(
      "lines 20001 to",
    ),
  );
});

test("finds an edit with other spaces by its rarest line", () => {
  const same = Array.from({ length: 5_000 }, () => "  return value;");
  const file = [...same, "  the one line", ...same].join("\n");
  const { text, ignored } = editText(file, {
    oldText: "return value;\nthe one line\nreturn value;",
    newText: "done();",
  });
  expect(ignored).toBe("the indentation");
  expect(text.split("\n").slice(4_998, 5_001)).toEqual([
    "  return value;",
    "  done();",
    "  return value;",
  ]);
});

test("ranks the same when it has seen the texts before", () => {
  const common = commonWords("the a");
  const items = [
    { name: "read_file", description: "Reads the file" },
    { name: "create_issue", description: "Creates a new issue on GitHub" },
  ];
  const first = rank("create an issue", items, common);
  expect(first[0].item.name).toBe("create_issue");
  expect(rank("create an issue", items, common)).toEqual(first);
  // What counts as common belongs to the caller, not to the text.
  const other = rank("create an issue", items, commonWords("issue create"));
  expect(other[0].score).toBe(0);
});

test("draws the open block again when it, the width or the room changes", () => {
  const source = "- one two three\n- four";
  const wide = renderOpen(source, 60, 10);
  expect(renderOpen(source, 60, 10)).toBe(wide);
  expect(renderOpen(source, 60, 1)).toBe(wide.split("\n").at(-1)!);
  expect(renderOpen(`${source} five`, 60, 10)).toContain("five");
  expect(renderOpen(source, 60, 0)).toBe("");
});

test("lists files in order, with folders read in advance", async () => {
  const expected: string[] = [];
  for (let index = 10; index < 50; index++) {
    await mkdir(`d${index}/inner`, { recursive: true });
    await writeFile(`d${index}/a.txt`, "");
    await writeFile(`d${index}/inner/b.txt`, "");
    expected.push(`d${index}/a.txt`, `d${index}/inner/b.txt`);
  }
  const found: string[] = [];
  for await (const path of filesIn(process.cwd()))
    found.push(path.slice(process.cwd().length + 1));
  expect(found).toEqual(expected);
});

/** Folders that changed just now are always read again. */
const SETTLED_MS = 2_100;

test("sees secret files that come and go in folders it remembers", async () => {
  const workspace = process.cwd();
  const secrets = async (): Promise<string[]> =>
    (await findProtectedPaths(workspace)).secrets.map((path) =>
      path.slice(workspace.length + 1),
    );
  await mkdir("deep/er", { recursive: true });
  await mkdir("other");
  await writeFile("other/plain.txt", "");
  await symlink(join(workspace, "other/target"), "deep/link.pem");
  await Bun.sleep(SETTLED_MS);
  expect(await secrets()).toEqual([]);
  expect(await secrets()).toEqual([]);

  await writeFile("deep/er/.env", "");
  // A command can set this time back, but not the one of the change itself.
  await utimes("deep/er", new Date(0), new Date(0));
  expect(await secrets()).toEqual(["deep/er/.env"]);

  // The folder of the link is the same as before, and only its target is new.
  await writeFile("other/target", "");
  expect((await secrets()).sort()).toEqual(["deep/er/.env", "other/target"]);

  await rm("deep/er/.env");
  expect(await secrets()).toEqual(["other/target"]);
}, 10_000);
