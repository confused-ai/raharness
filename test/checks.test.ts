import { beforeEach, expect, test } from "bun:test";
import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  compareResults,
  readResult,
  shorten,
  type Result,
} from "../src/checks/failures";
import { findChecks, type CheckKind } from "../src/checks/find";
import { loadChecks, saveChecks } from "../src/storage/project-checks";
import { enterWorkspace } from "./support";

let workspace: string;
beforeEach(async () => {
  workspace = await enterWorkspace();
});

const files = async (contents: Record<string, unknown>): Promise<void> => {
  for (const [path, content] of Object.entries(contents))
    await Bun.write(
      path,
      typeof content === "string" ? content : JSON.stringify(content),
    );
};

const commands = async (): Promise<Partial<Record<CheckKind, string>>> =>
  Object.fromEntries(
    (await findChecks(workspace)).map(({ kind, command }) => [kind, command]),
  );

const read = (kind: CheckKind, printed: string, exitCode = 1): Result =>
  readResult(kind, { exitCode, timedOut: false, printed });

/** What real programs have printed; only the folders were renamed. */
const sample = async (name: string, kind: CheckKind): Promise<string[]> => {
  const path = join(import.meta.dir, "samples", "checks", `${name}.txt`);
  return read(kind, await Bun.file(path).text()).failures.list;
};

test("finds the scripts of a project, with the runner that it uses", async () => {
  await files({
    "package.json": {
      scripts: { typecheck: "tsc", lint: "eslint .", test: "vitest run" },
    },
    "pnpm-lock.yaml": "",
  });

  expect(await commands()).toEqual({
    typecheck: "pnpm run typecheck",
    lint: "pnpm run lint",
    test: "pnpm run test",
  });
});

test("skips scripts that never end, change files or are no checks", async () => {
  await files({
    "package.json": {
      scripts: {
        typecheck: "tsc --watch",
        lint: "eslint --fix .",
        test: 'echo "Error: no test specified" && exit 1',
      },
    },
  });

  expect(await commands()).toEqual({});
});

test("knows a check by all that it runs, not only by its name", async () => {
  const scripts = {
    pretest: "echo a",
    test: "npm run unit",
    unit: "node b.js",
  };
  await files({ "package.json": { scripts }, "package-lock.json": "{}" });
  const [before] = await findChecks(workspace);

  await files({
    "package.json": { scripts: { ...scripts, unit: "node c.js" } },
  });
  const [after] = await findChecks(workspace);

  expect(after!.command).toBe(before!.command);
  expect(after!.definition).not.toBe(before!.definition);
  expect(before!.definition).toContain("node b.js");
  expect(before!.definition).toContain("echo a");
});

test("finds the checks of Makefiles, Python, Rust and Go projects", async () => {
  await files({ Makefile: "test:\n\tsh run.sh\n\nlint: test\n\tsh lint.sh\n" });
  expect(await commands()).toEqual({ lint: "make lint", test: "make test" });

  workspace = await enterWorkspace();
  await files({
    "pyproject.toml": "[tool.pytest.ini_options]\n[tool.ruff]\n",
    "tests/test_a.py": "",
  });
  await mkdir(".venv/bin", { recursive: true });
  await files({ ".venv/bin/python": "" });
  await chmod(".venv/bin/python", 0o755);
  const python = await commands();
  expect(python.test).toBe(".venv/bin/python -m pytest");
  expect(python.lint).toStartWith(".venv/bin/python -m ruff check");

  workspace = await enterWorkspace();
  await files({ "Cargo.toml": '[package]\nname = "a"\n' });
  expect((await commands()).test).toStartWith("cargo test");

  workspace = await enterWorkspace();
  await files({ "go.mod": "module a\n" });
  expect((await commands()).test).toBe("go test ./...");
});

test("finds nothing in a folder without a project", async () => {
  await files({ "notes.txt": "hello", "package.json": "{ not json" });

  expect(await findChecks(workspace)).toEqual([]);
});

test("reads which tests fail from the output of real test runners", async () => {
  expect(await sample("bun", "test")).toEqual([
    "a.test.js: sum > adds two",
    "a.test.js: throws",
    "b.test.js: Unhandled error between tests",
  ]);
  expect(await sample("node", "test")).toEqual(["adds two", "sum"]);
  expect(await sample("go-test", "test")).toEqual([
    "TestAdd",
    "example",
    "example/sub [build failed]",
  ]);
  expect(await sample("pytest", "test")).toEqual(["test_b.py"]);
  expect(await sample("unittest", "test")).toEqual([
    "test_y (test_u.T.test_y)",
    "test_x (test_u.T.test_x)",
  ]);
});

test("reads the errors of type checks and linters without line numbers", async () => {
  const errors = await sample("tsc", "typecheck");

  expect(errors).toHaveLength(4);
  expect(errors[0]).toBe(
    "t.ts: error TS2322: Type 'number' is not assignable to type 'string'.",
  );
  expect(await sample("tsc-pretty", "typecheck")).toEqual(errors);
  expect(await sample("mypy", "typecheck")).toHaveLength(1);
  expect(await sample("ruff", "lint")).toHaveLength(6);
  expect(await sample("go-vet", "typecheck")).toHaveLength(1);
});

test("does not take a run without any test for a success", () => {
  expect(read("test", "Ran 0 tests across 0 files.", 0).problem).toBe(
    "no tests ran",
  );
  expect(read("test", "ℹ tests 0\nℹ pass 0", 0).problem).toBe("no tests ran");
  expect(read("test", " 3 pass\n 0 fail\nRan 3 tests.", 0).problem).toBe(
    undefined,
  );
});

test("tells a missing program from a failing check", () => {
  const missing = "the command cannot be run here";

  expect(read("test", "sh: pytest: command not found", 127).problem).toBe(
    missing,
  );
  expect(read("test", "python3: No module named pytest", 1).problem).toBe(
    missing,
  );
  expect(read("test", "1 failed", 1).problem).toBeUndefined();
});

test("compares by what fails, not by where or how long", () => {
  const tsc = (line: number, ...names: string[]) =>
    read(
      "typecheck",
      names
        .map(
          (name) =>
            `a.ts(${line},1): error TS2304: Cannot find name '${name}'.`,
        )
        .join("\n"),
    );

  expect(compareResults(tsc(1, "x"), tsc(9, "x"))).toEqual({
    added: [],
    more: 0,
  });
  expect(compareResults(tsc(1, "x"), tsc(1, "x", "y"))!.added).toEqual([
    "a.ts: error TS2304: Cannot find name 'y'.",
  ]);
  // The same words a second time are one more error.
  expect(compareResults(tsc(1, "x"), tsc(1, "x", "x"))!.added).toHaveLength(1);
});

test("says so if two unreadable outputs cannot be compared", () => {
  expect(
    compareResults(read("test", "it broke"), read("test", "it broke badly")),
  ).toBeUndefined();
  expect(
    compareResults(
      read("test", "it broke in 5 ms"),
      read("test", "it broke in 7 ms"),
    ),
  ).toEqual({ added: [], more: 0 });
});

test("does not trust a list that a crash has cut short", () => {
  const before = read("test", "(fail) a\n 1 fail\nRan 9 tests.", 1);

  expect(
    compareResults(before, read("test", "(fail) a\nSegmentation fault", 139)),
  ).toBeUndefined();
});

test("shortens a long output to its start and its end", () => {
  const text = Array.from({ length: 500 }, (_, i) => `line ${i}`).join("\n");
  const short = shorten(text, 400);

  expect(short.length).toBeLessThanOrEqual(400);
  expect(short).toContain("line 0\n");
  expect(short).toEndWith("line 499");
  expect(shorten("short", 400)).toBe("short");
});

test("keeps the confirmed checks of each project apart", async () => {
  const file = join(workspace, "kept", "checks.json");
  const check = {
    kind: "test" as const,
    command: "make test",
    definition: "x",
  };
  saveChecks("/one", { found: [check], use: [check] }, file);
  saveChecks("/two", { found: [check], use: [] }, file);

  expect(loadChecks("/one", file)?.use).toEqual([check]);
  expect(loadChecks("/two", file)?.use).toEqual([]);
  expect(loadChecks("/three", file)).toBeUndefined();

  saveChecks("/one", undefined, file);
  expect(loadChecks("/one", file)).toBeUndefined();
  expect(loadChecks("/two", file)?.use).toEqual([]);
});
