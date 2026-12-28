import { beforeEach, expect, test } from "bun:test";
import {
  definitionFinder,
  outline,
  searchedName,
} from "../src/tools/definitions";
import { enterWorkspace, executeTool } from "./support";

const search = (input: Record<string, unknown>) =>
  executeTool("search_files", input, 10_000);

beforeEach(async () => void (await enterWorkspace()));

test.each([
  ["a.ts", "run", "export async function run("],
  ["a.ts", "run", "  async run(a: string): Promise<void> {"],
  ["a.ts", "run", "  private run = async (x) => {"],
  ["a.tsx", "Foo", "export default class Foo extends X {"],
  ["a.js", "gen", "function* gen() {"],
  ["a.js", "$el", "let $el;"],
  ["a.py", "run", "    async def run(self):"],
  ["a.go", "Run", "func (s *Server) Run(ctx context.Context) error {"],
  ["a.rs", "run", "    pub(crate) async fn run<T>(x: T) {"],
  ["A.java", "run", "    public static <T> List<T> run(String a) {"],
  ["a.cs", "Run", "    public async Task<int> Run("],
  ["a.kt", "ext", "fun String.ext() = 1"],
  ["a.php", "run", "    public static function run($a)"],
  ["a.rb", "run", "  def self.run(a)"],
  ["a.c", "main", "int main(int argc, char **argv) {"],
  ["a.cpp", "run", "void Server::run() {"],
  ["a.sql", "users", 'CREATE TABLE IF NOT EXISTS public."users" ('],
  ["a.sh", "build", "build() {"],
])("knows a definition in %s: %s", (path, name, line) => {
  expect(definitionFinder(path, name)?.(line)).toBe(true);
});

test.each([
  ["a.ts", "run", "  run(() => {"],
  ["a.ts", "run", "  if (run(x)) {"],
  ["a.ts", "run", "  await run(x) {"],
  ["a.ts", "run", "export function runAll() {"],
  ["a.ts", "run", "const x = run"],
  ["a.py", "run", "  x = run()"],
  ["a.go", "Run", "\ts.Run(ctx)"],
  ["a.c", "foo", "int foo(void);"],
  ["A.java", "run", "    private int x = run("],
])("knows a use in %s: %s", (path, name, line) => {
  expect(definitionFinder(path, name)?.(line)).toBe(false);
});

test("a long line cannot hold up the patterns", () => {
  const lines = [" ".repeat(390), "public ".repeat(56), "static a ".repeat(44)];
  const start = performance.now();
  for (const ending of "ts py go rs java php rb c sql sh".split(" "))
    for (const line of lines) definitionFinder(`a.${ending}`)?.(`${line}(`);
  expect(performance.now() - start).toBeLessThan(500);
});

test("only a search for a name is about a definition", () => {
  expect(searchedName("\\bfoo\\b")).toBe("foo");
  expect(searchedName("foo.*bar")).toBeUndefined();
  expect(searchedName("foo|bar")).toBeUndefined();
});

test("a search for a name says first where it is defined", async () => {
  await Bun.write("a.ts", "load();\nload();\n");
  await Bun.write("b.ts", "export function load() {}\n");
  expect(await search({ pattern: "load" })).toBe(
    "Defined at:\nb.ts:1: export function load() {}\nOther matches:\na.ts:1: load();\na.ts:2: load();",
  );
  // Other searches stay in the order of the files.
  expect(await search({ pattern: "load\\(" })).toStartWith("a.ts:1");
});

test("finds the definition past the limit", async () => {
  await Bun.write("a.ts", "load();\n".repeat(10));
  await Bun.write("b.ts", "load();\nfunction load() {}\n");
  expect(await search({ pattern: "load", max_results: 3 })).toBe(
    "Defined at:\nb.ts:2: function load() {}\nOther matches:\na.ts:1: load();\na.ts:2: load();\n[more than 3 matches; narrow the pattern or path]",
  );
});

test("a name that is defined everywhere is searched like any text", async () => {
  await Bun.write("a.ts", "use(result);\n" + "const result = 1;\n".repeat(20));
  const output = await search({ pattern: "result" });
  expect(output).toStartWith("a.ts:1: use(result);");
  expect(output).not.toContain("Defined at");
  expect(output.split("\n")).toHaveLength(21);
});

const longFile = [
  ...Array.from({ length: 900 }, (_, index) => `// line ${index} of many`),
  "export class Late {",
  "  run() {",
  "    const local = 1;",
  "  }",
  "}",
].join("\n");

test("the first page of a long file says what is defined further down", async () => {
  await Bun.write("long.ts", longFile);
  const page = await executeTool("read_file", { path: "long.ts" }, 10_000);
  expect(page).toEndWith(
    "[Defined further down:\n901: export class Late {\n902:   run() {]",
  );
  for (const input of [{ offset: 2 }, { limit: 5 }])
    expect(
      await executeTool("read_file", { path: "long.ts", ...input }, 10_000),
    ).not.toContain("Defined further down");
  await Bun.write("long.txt", longFile);
  expect(
    await executeTool("read_file", { path: "long.txt" }, 10_000),
  ).not.toContain("Defined further down");
});

test("an outline leaves out what is inside before it gets long", () => {
  const classes = Array.from(
    { length: 30 },
    (_, index) => `class A${index}:\n    def run(self):`,
  ).join("\n");
  const lines = outline("a.py", classes, 1)?.split("\n");
  expect(lines).toHaveLength(30);
  expect(lines?.[1]).toBe("3: class A1:");
});
