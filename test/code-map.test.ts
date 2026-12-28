import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { rankCode, readCode, showRanked } from "../src/tools/code-map";
import { definedNameFinder } from "../src/tools/definitions";
import { enterWorkspace, executeTool } from "./support";

let workspace: string;
beforeEach(async () => {
  workspace = await enterWorkspace();
});
afterEach(async () => {
  process.chdir(import.meta.dir);
  await rm(workspace, { recursive: true, force: true });
});

const map = (input: object = {}) => executeTool("code_map", input, 10_000);
const rank = (files: Record<string, string>, focus?: string): string[] =>
  rankCode(
    Object.entries(files).flatMap(([path, text]) => readCode(path, text) ?? []),
    focus,
  ).map(({ definition }) => definition.name);

test("tells which name a line defines", () => {
  const nameIn = (path: string, line: string) =>
    definedNameFinder(path)?.(line);
  expect(nameIn("a.ts", "export async function readAll(x: string) {")).toBe(
    "readAll",
  );
  expect(nameIn("a.ts", "  const inner = 1;")).toBeUndefined();
  expect(nameIn("a.ts", "readAll(1);")).toBeUndefined();
  expect(nameIn("a.py", "    async def load(self):")).toBe("load");
  expect(nameIn("a.go", "func (s *Store) Save(x int) error {")).toBe("Save");
  expect(nameIn("a.rs", "pub(crate) struct Ignore {")).toBe("Ignore");
  expect(nameIn("A.java", "  public static void main(String[] a) {")).toBe(
    "main",
  );
  expect(nameIn("a.sql", "CREATE TABLE users (")).toBe("users");
  expect(nameIn("notes.txt", "class Note")).toBeUndefined();
});

test("shows what the rest of the code uses most", async () => {
  await mkdir("src");
  await Bun.write(
    "src/store.ts",
    "export class NoteStore {\n}\n\nexport function neverUsed() {\n}\n",
  );
  for (const name of ["a", "b", "c"])
    await Bun.write(
      `src/${name}.ts`,
      `import { NoteStore } from "./store";\nexport const make_${name} = () => new NoteStore();\n`,
    );
  await Bun.write("README.md", "class Fake");
  const content = await map();
  expect(content).toStartWith("src/store.ts\n1: export class NoteStore {");
  expect(content).toContain("definitions in 4 code files");
  expect(content).not.toContain("README");
  expect(await map({ path: "src/a.ts" })).toContain(
    "src/a.ts\n2: export const make_a",
  );
});

test("leaves out secrets and what git ignores, and stays in the folder", async () => {
  await Bun.write(".gitignore", "built.ts\n");
  await Bun.write("built.ts", "export function builtThing() {}\n");
  await Bun.write(
    "keys.ts",
    `export function secretThing() {}\nconst key = "AKIA${"Q".repeat(16)}";\n`,
  );
  await Bun.write("main.ts", "export function mainThing() {}\n");
  const content = await map();
  expect(content).toContain("mainThing");
  expect(content).not.toMatch(/builtThing|secretThing|AKIA/);
  expect(content).toContain("left out: 1 that may contain secrets");
  await expect(map({ path: ".." })).rejects.toThrow();
});

test("says so if there is no code", async () => {
  await Bun.write("notes.txt", "class Note");
  expect(await map()).toBe("There is no code in a known language here.");
});

test("counts only what a file can mean", () => {
  // `path` is private, and `Token` belongs to another language.
  const [first] = rank({
    "a.ts": 'import { openFile } from "./b";\nconst path = openFile(path);',
    "b.ts":
      "export function openFile() {}\nconst path = 1;\nexport function text() {}",
    "c.ts": "import x from 'y';\n// text text text text path Token\nx(path);",
    "d.py": "class Token:\n    pass",
  });
  expect(first).toBe("openFile");
  // Exported somewhere else than where it is defined.
  expect(
    rank({
      "a.ts": 'import { later } from "./b";\nlater();',
      "b.ts": "export const other = 1;\nfunction later() {}\nexport { later };",
    })[0],
  ).toBe("later");
});

test("puts what has to do with the task first", () => {
  const files = {
    "a.py": "from b import MainThing\nMainThing()\nMainThing()",
    "c.py": "from b import MainThing\nMainThing()",
    "b.py": "class MainThing:\n    pass",
    "undo.py": "def restore_file():\n    pass",
  };
  expect(rank(files)[0]).toBe("MainThing");
  expect(rank(files, "undo")[0]).toBe("restore_file");
  expect(rank(files, "nothing like it")[0]).toBe("MainThing");
});

test("shows no more than fits, and not one file only", () => {
  const large = Array.from(
    { length: 100 },
    (_, index) => `export function helper${index}() {}`,
  ).join("\n");
  const ranked = rankCode([
    readCode("large.ts", large)!,
    readCode("small.ts", "export function smallOne() {}")!,
  ]);
  const { text, count } = showRanked(ranked, 5_000);
  expect(count).toBe(13);
  expect(text).toContain("smallOne");
  expect(showRanked(ranked, 200).text.length).toBeLessThanOrEqual(200);
  expect(showRanked(ranked, 0)).toEqual({ text: "", count: 0 });
});
