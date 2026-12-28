import { stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

export const CHECK_KINDS = ["typecheck", "lint", "test"] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];

export const checkSchema = z.object({
  kind: z.enum(CHECK_KINDS),
  command: z.string(),
  /** What the command stands for, such as the body of a script. */
  definition: z.string(),
});

/** A command of the project that says whether the project is in order. */
export type Check = z.infer<typeof checkSchema>;

/** Larger files are not read for this. */
const MAX_FILE_BYTES = 1_000_000;

const SCRIPT_NAMES: Record<CheckKind, string[]> = {
  typecheck: [
    "typecheck",
    "type-check",
    "types:check",
    "check-types",
    "check:types",
    "ts:check",
    "tsc",
  ],
  lint: ["lint", "lint:check", "check:lint"],
  test: ["test"],
};

/** Would never end, change files, or is the text that npm puts there. */
const UNFIT_SCRIPT =
  /\bnodemon\b|--watch(?:All)?(?![\w-]|=false)|\btsc\b.*\s-w\b|\bvitest\s+(?:watch|dev)\b|--fix(?![\w-])|--write\b|--apply\b|no test specified/i;
const SCRIPT_CALL = /\b(?:npm|pnpm|yarn|bun)(?:\s+run)?\s+([\w:.-]+)/g;

const JS_TESTS = "*{.test,.spec,_test,_spec}.{js,jsx,ts,tsx,mjs,cjs}";
const PYTHON_TESTS = "{test_*,*_test}.py";

/**
 * The checks that a project seems to have, at most one of each kind. They are
 * only a proposal: the text of a project must not decide what runs, so nothing
 * of this runs before the user has confirmed it.
 */
export async function findChecks(workspace: string): Promise<Check[]> {
  const project = new Project(workspace);
  const found = await Promise.all(
    [fromPackage, fromMakefile, fromPython, fromCargo, fromGo].map((find) =>
      find(project),
    ),
  );
  const checks = found.flat();
  return CHECK_KINDS.flatMap(
    (kind) => checks.find((check) => check.kind === kind) ?? [],
  );
}

class Project {
  constructor(private readonly folder: string) {}

  /** The text of a file, empty if there is none that can be read. */
  async read(name: string): Promise<string> {
    const path = join(this.folder, name);
    try {
      const file = await stat(path);
      if (!file.isFile() || file.size > MAX_FILE_BYTES) return "";
      return await Bun.file(path).text();
    } catch {
      return "";
    }
  }

  async has(name: string): Promise<boolean> {
    return stat(join(this.folder, name)).then(
      () => true,
      () => false,
    );
  }

  async firstOf(names: string[]): Promise<string | undefined> {
    for (const name of names) if (await this.has(name)) return name;
    return undefined;
  }

  /** The first file with such a name, at most two folders deep. */
  async find(name: string): Promise<string | undefined> {
    for (const folder of ["", "*/", "*/*/"]) {
      const paths = new Bun.Glob(folder + name).scan({ cwd: this.folder });
      for await (const path of paths)
        if (!/(?:^|[\\/])node_modules[\\/]/.test(path)) return path;
    }
    return undefined;
  }
}

const packageSchema = z.object({
  packageManager: z.string().optional().catch(undefined),
  scripts: z.record(z.string(), z.unknown()).catch({}),
});

async function fromPackage(project: Project): Promise<Check[]> {
  const text = await project.read("package.json");
  const { packageManager = "", scripts } = parsePackage(text);
  const runner =
    /^(?:bun|pnpm|yarn|npm)(?=@)/.exec(packageManager)?.[0] ??
    (await runnerByLockFile(project));

  const checks = CHECK_KINDS.flatMap((kind): Check[] => {
    const name = SCRIPT_NAMES[kind].find(
      (name) => scripts.has(name) && !UNFIT_SCRIPT.test(scripts.get(name)!),
    );
    return name === undefined
      ? []
      : [
          {
            kind,
            command: `${runner} run ${name}`,
            definition: scriptText(name, scripts),
          },
        ];
  });

  const has = (kind: CheckKind) => checks.some((check) => check.kind === kind);
  if (!has("typecheck") && (await canTypecheck(project)))
    checks.push({
      kind: "typecheck",
      command: "node_modules/.bin/tsc --noEmit",
      definition: "",
    });
  // Other projects may need a test runner that they do not name in a script.
  const isForBun = text === "" || runner === "bun";
  if (!has("test") && !scripts.has("test") && isForBun)
    if (!(await project.firstOf(["deno.json", "deno.jsonc"])))
      if (await project.find(JS_TESTS))
        checks.push({ kind: "test", command: "bun test", definition: "" });
  return checks;
}

function parsePackage(text: string): {
  packageManager?: string;
  scripts: Map<string, string>;
} {
  try {
    const { packageManager, scripts } = packageSchema.parse(JSON.parse(text));
    return {
      packageManager,
      scripts: new Map(
        Object.entries(scripts).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      ),
    };
  } catch {
    return { scripts: new Map() };
  }
}

async function runnerByLockFile(project: Project): Promise<string> {
  const lockFile = await project.firstOf([
    "bun.lock",
    "bun.lockb",
    "pnpm-lock.yaml",
    "yarn.lock",
  ]);
  return lockFile ? /^[a-z]+/.exec(lockFile)![0] : "npm";
}

/**
 * The body of a script with those that run before and after it, and with the
 * scripts that it calls: a change of any of them changes what is run.
 */
function scriptText(name: string, scripts: Map<string, string>): string {
  const names = new Set([`pre${name}`, name, `post${name}`]);
  const lines: string[] = [];
  // Those that are added on the way are visited too.
  for (const each of names) {
    const body = scripts.get(each);
    if (body === undefined) continue;
    lines.push(`${each}: ${body}`);
    for (const [, called] of body.matchAll(SCRIPT_CALL)) names.add(called!);
  }
  return lines.length === 1 ? scripts.get(name)! : lines.join("\n");
}

async function canTypecheck(project: Project): Promise<boolean> {
  const config = await project.read("tsconfig.json");
  // With references, tsc without --build checks nothing.
  return (
    config !== "" &&
    !/"references"\s*:/.test(config) &&
    (await project.has("node_modules/.bin/tsc"))
  );
}

async function fromMakefile(project: Project): Promise<Check[]> {
  const name = await project.firstOf(["GNUmakefile", "makefile", "Makefile"]);
  if (!name) return [];
  const text = `${await project.read(name)}\n`;
  return CHECK_KINDS.flatMap((kind): Check[] => {
    const names = kind === "typecheck" ? "typecheck|type-check" : kind;
    const rule = new RegExp(
      `^(${names})[ \\t]*:(?!=)(.*)\\n((?:\\t.*\\n)*)`,
      "m",
    ).exec(text);
    if (!rule || UNFIT_SCRIPT.test(rule[3]!)) return [];
    const lines = [rule[2]!, ...rule[3]!.split("\n")];
    return [
      {
        kind,
        command: `make ${rule[1]}`,
        definition: lines
          .map((line) => line.trim())
          .filter(Boolean)
          .join("\n"),
      },
    ];
  });
}

async function fromPython(project: Project): Promise<Check[]> {
  const [settings, setup, requirements, devRequirements] = await Promise.all(
    [
      "pyproject.toml",
      "setup.cfg",
      "requirements.txt",
      "requirements-dev.txt",
    ].map((name) => project.read(name)),
  );
  const has = (names: string[]) => project.firstOf(names);
  const run = await pythonModule(project);
  const check = (kind: CheckKind, module: string): Check => ({
    kind,
    command: run + module,
    definition: "",
  });

  const checks: Check[] = [];
  if (/^\[tool\.mypy\]/m.test(settings!) || /^\[mypy\]/m.test(setup!))
    checks.push(check("typecheck", "mypy ."));
  else if (await has(["mypy.ini", ".mypy.ini"]))
    checks.push(check("typecheck", "mypy ."));
  else if (
    /^\[tool\.pyright\]/m.test(settings!) ||
    (await has(["pyrightconfig.json"]))
  )
    checks.push(check("typecheck", "pyright"));

  if (
    /^\[tool\.ruff\b/m.test(settings!) ||
    (await has(["ruff.toml", ".ruff.toml"]))
  )
    checks.push(check("lint", "ruff check ."));

  const usesPytest =
    /\bpytest\b/.test(settings! + setup! + requirements! + devRequirements!) ||
    (await has(["pytest.ini", "conftest.py", "tests/conftest.py"]));
  if (usesPytest) checks.push(check("test", "pytest"));
  else {
    const file = await project.find(PYTHON_TESTS);
    if (file && /\bunittest\b/.test(await project.read(file))) {
      const folder = file.includes("/")
        ? file.slice(0, file.lastIndexOf("/"))
        : ".";
      // The folder goes to a shell.
      if (/^[\w./-]+$/.test(folder))
        checks.push(check("test", `unittest discover -s ${folder}`));
    }
  }
  return checks;
}

/** How to run a Python module with what is installed for the project. */
async function pythonModule(project: Project): Promise<string> {
  if (await project.has(".venv/bin/python")) return ".venv/bin/python -m ";
  if (await project.has("uv.lock"))
    return "uv run --offline --no-sync python -m ";
  if (await project.has("poetry.lock")) return "poetry run python -m ";
  return "python3 -m ";
}

async function fromCargo(project: Project): Promise<Check[]> {
  if (!(await project.has("Cargo.toml"))) return [];
  return [
    { kind: "typecheck", command: "cargo check --offline", definition: "" },
    { kind: "test", command: "cargo test --offline", definition: "" },
  ];
}

async function fromGo(project: Project): Promise<Check[]> {
  if (!(await project.has("go.mod"))) return [];
  return [
    { kind: "typecheck", command: "go vet ./...", definition: "" },
    { kind: "test", command: "go test ./...", definition: "" },
  ];
}
