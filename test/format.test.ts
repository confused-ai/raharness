import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmod } from "node:fs/promises";
import { bubblewrapArgs } from "../src/sandbox/linux";
import { Toolbox, builtInTools } from "../src/tools";
import { KnownFiles } from "../src/tools/known-files";
import { enterWorkspace } from "./support";

const tools = new Toolbox(builtInTools);
let files: KnownFiles;

const run = (name: string, input: unknown, timeoutMs = 10_000) =>
  tools.execute(name, input, { timeoutMs, files });
const write = (path: string, content: string) =>
  run("write_file", { path, content });
const replace = (path: string, old_text: string, new_text: string) =>
  run("edit_file", { path, old_text, new_text });
const textOf = (path: string): Promise<string> => Bun.file(path).text();

async function program(path: string, script: string): Promise<void> {
  await Bun.write(path, `#!/bin/sh\n${script}\n`);
  await chmod(path, 0o755);
}

/** Stands in for prettier: uses single spaces, and fails if it finds "broken". */
const usePrettier = async (
  script = `text=$(cat); case "$text" in *broken*) exit 2;; esac; printf '%s\\n' "$text" | tr -s ' '`,
) => {
  await Bun.write(".prettierrc", "{}");
  await program("node_modules/.bin/prettier", script);
};

beforeEach(async () => {
  await enterWorkspace();
  files = new KnownFiles();
});
afterEach(() => {
  delete Bun.env.FORMAT_EDITS;
});

test("a new file is formatted, and the model learns what changed", async () => {
  await usePrettier();
  const result = await write("a.ts", "let  a = 1;\nlet b = 2;\n");
  expect(await textOf("a.ts")).toBe("let a = 1;\nlet b = 2;\n");
  expect(result).toContain("Then prettier formatted it");
  expect(result).toContain("+1: let a = 1;");
  expect(result).not.toContain("let b");
  // It knows the file as it is now.
  await replace("a.ts", "let a = 1;", "let  a = 3;");
  expect(await textOf("a.ts")).toBe("let a = 3;\nlet b = 2;\n");
});

test("an edit shows the lines as they were formatted", async () => {
  await usePrettier();
  await Bun.write("a.ts", "let a = 1;\n");
  await run("read_file", { path: "a.ts" });
  const result = await replace("a.ts", "a = 1", "a  =  2");
  expect(result).toContain("Then prettier formatted the file");
  expect(result).toContain("+1: let a = 2;");
});

test("a file that was not formatted before is left alone", async () => {
  await usePrettier();
  await Bun.write("a.ts", "let  a = 1;\nlet b = 2;\n");
  await run("read_file", { path: "a.ts" });
  const result = await replace("a.ts", "b = 2", "b  = 3");
  expect(await textOf("a.ts")).toBe("let  a = 1;\nlet b  = 3;\n");
  expect(result).not.toContain("prettier");
});

test("a file is formatted again once a broken edit is repaired", async () => {
  await usePrettier();
  await write("a.ts", "let a = 1;\n");
  await replace("a.ts", "a = 1", "a  = broken");
  expect(await textOf("a.ts")).toBe("let a  = broken;\n");
  await replace("a.ts", "broken", "2");
  expect(await textOf("a.ts")).toBe("let a = 2;\n");
});

test("only a formatter that the project uses is run", async () => {
  await program("node_modules/.bin/prettier", "echo formatted");
  await write("a.ts", "let  a;\n");
  expect(await textOf("a.ts")).toBe("let  a;\n");

  await Bun.write("package.json", '{"devDependencies": {"prettier": "3"}}');
  await write("b.ts", "let  b;\n");
  expect(await textOf("b.ts")).toBe("formatted\n");
  await write("notes.txt", "a  b\n");
  expect(await textOf("notes.txt")).toBe("a  b\n");

  Bun.env.FORMAT_EDITS = "off";
  await write("c.ts", "let  c;\n");
  expect(await textOf("c.ts")).toBe("let  c;\n");
});

test("the settings nearest to the file decide, and it can be installed above", async () => {
  await usePrettier("echo from-prettier");
  await program("node_modules/.bin/biome", "pwd");
  await Bun.write("packages/it's one/biome.json", "{}");
  await write("packages/it's one/src/a.ts", "a\n");
  expect(await textOf("packages/it's one/src/a.ts")).toEndWith(
    "/packages/it's one\n",
  );
  await write("packages/two/a.ts", "a\n");
  expect(await textOf("packages/two/a.ts")).toBe("from-prettier\n");
});

test("a formatter cannot change anything by itself", async () => {
  await usePrettier(
    'cat; echo x > stolen.txt; echo x > a.ts; echo x > "$TMPDIR/x"; true',
  );
  await write("a.ts", "let a;\n");
  expect(await textOf("a.ts")).toBe("let a;\n");
  expect(await Bun.file("stolen.txt").exists()).toBe(false);
});

test("a formatter that fails, hangs or prints nothing does no harm", async () => {
  for (const script of ["echo half; exit 1", "sleep 30", "cat > /dev/null"]) {
    await usePrettier(script);
    const path = `${Bun.hash(script)}.ts`;
    const start = performance.now();
    const result = await run(
      "write_file",
      { path, content: "let  a;\n" },
      1_000,
    );
    expect(performance.now() - start).toBeLessThan(5_000);
    expect(result).toBe("File written.");
    expect(await textOf(path)).toBe("let  a;\n");
  }
});

test("what the user saves while the formatter runs is kept", async () => {
  await usePrettier("cat > /dev/null; sleep 1; echo formatted");
  const writing = write("a.ts", "let  a;\n");
  while (!(await Bun.file("a.ts").exists())) await Bun.sleep(10);
  await Bun.write("a.ts", "by the user\n");
  await writing;
  expect(await textOf("a.ts")).toBe("by the user\n");
  await expect(replace("a.ts", "by", "for")).rejects.toThrow("not the same");
});

test("on Linux, a read-only sandbox binds nothing for writing", () => {
  const paths = {
    secrets: [],
    settings: [],
    gitControl: [],
    gitFolders: ["/work/.git"],
  };
  const args = (readOnly: boolean) =>
    bubblewrapArgs("/work", "/home/me", paths, ["true"], readOnly);
  expect(args(false)).toContain("--bind");
  expect(args(true)).not.toContain("--bind");
});
