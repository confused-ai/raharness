import { access, realpath } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { errorMessage } from "../errors";
import { logEvent } from "../logger";
import { isWithin } from "../paths";
import { spawnSandboxedCommand } from "../sandbox";
import { readPipe } from "./command-output";
import type { ToolContext } from "./tool";
import { writeAtomically } from "./write-atomically";

/** An edit should not feel slow. Without an answer by then, the file stays as it is. */
const MAX_WAIT_MS = 10_000;
/** Longer files take long, and are rarely written by hand. */
const MAX_CHARS = 500_000;
const BYTE_ORDER_MARK = "\uFEFF";
const DEFAULT_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

const SCRIPTS = ".js .jsx .mjs .cjs .ts .tsx .mts .cts .json .jsonc .css";
const PYTHON = ".py .pyi";

type Formatter = {
  name: string;
  extensions: Set<string>;
  /** Whether the project whose files are in this folder formats its code with it. */
  isUsedIn: (folder: string) => Promise<boolean>;
  /** Folders of the project that can hold it. Otherwise it is one of the system. */
  installedIn: string[];
  /** Has it read a file from its input, and print the result. */
  args: (path: string) => string[];
};

const extensions = (list: string): Set<string> => new Set(list.split(" "));

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

const textOf = (path: string): Promise<string> =>
  Bun.file(path)
    .text()
    .catch(() => "");

const hasAny = async (folder: string, names: string[]): Promise<boolean> =>
  (await Promise.all(names.map((name) => exists(join(folder, name))))).some(
    Boolean,
  );

const PRETTIER_CONFIGS = [
  ".prettierrc",
  ...["json", "json5", "yaml", "yml", "toml"].map(
    (type) => `.prettierrc.${type}`,
  ),
  ...["js", "mjs", "cjs", "ts", "mts", "cts"].flatMap((type) => [
    `.prettierrc.${type}`,
    `prettier.config.${type}`,
  ]),
];

/** The first one that a project uses decides. */
const FORMATTERS: Formatter[] = [
  {
    name: "biome",
    extensions: extensions(`${SCRIPTS} .graphql`),
    isUsedIn: (folder) => hasAny(folder, ["biome.json", "biome.jsonc"]),
    installedIn: ["node_modules/.bin"],
    args: (path) => ["format", `--stdin-file-path=${path}`],
  },
  {
    name: "prettier",
    extensions: extensions(
      `${SCRIPTS} .json5 .scss .less .html .vue .md .mdx .yaml .yml .graphql`,
    ),
    isUsedIn: async (folder) =>
      (await hasAny(folder, PRETTIER_CONFIGS)) ||
      /"prettier"\s*:/.test(await textOf(join(folder, "package.json"))),
    installedIn: ["node_modules/.bin"],
    args: (path) => ["--stdin-filepath", path],
  },
  {
    name: "gofmt",
    extensions: extensions(".go"),
    isUsedIn: (folder) => hasAny(folder, ["go.mod"]),
    installedIn: [],
    args: () => [],
  },
  {
    name: "black",
    extensions: extensions(PYTHON),
    isUsedIn: async (folder) =>
      /^\[tool\.black\]/m.test(await textOf(join(folder, "pyproject.toml"))),
    installedIn: [".venv/bin", "venv/bin"],
    args: (path) => ["--quiet", "--stdin-filename", path, "-"],
  },
  {
    name: "ruff",
    extensions: extensions(PYTHON),
    isUsedIn: async (folder) =>
      (await hasAny(folder, ["ruff.toml", ".ruff.toml"])) ||
      /^\[tool\.ruff[\].]/m.test(await textOf(join(folder, "pyproject.toml"))),
    installedIn: [".venv/bin", "venv/bin"],
    args: (path) => ["format", "--no-cache", "--stdin-filename", path, "-"],
  },
];

type FoundFormatter = { name: string; folder: string; command: string[] };

/** The folder of a file and those above it, up to the workspace. */
function foldersAbove(path: string, workspace: string): string[] {
  const folders: string[] = [];
  let folder = dirname(path);
  while (isWithin(workspace, folder)) {
    folders.push(folder);
    if (folder === workspace) break;
    folder = dirname(folder);
  }
  return folders;
}

async function programOf(
  { name, installedIn }: Formatter,
  folders: string[],
): Promise<string | undefined> {
  for (const folder of folders)
    for (const place of installedIn) {
      const program = join(folder, place, name);
      if (await exists(program)) return program;
    }
  // Another version of these than the project's own would format differently.
  if (installedIn.includes("node_modules/.bin")) return undefined;
  return Bun.which(name) ?? undefined;
}

async function findFormatter(
  path: string,
  workspace: string,
): Promise<FoundFormatter | undefined> {
  const extension = extname(path).toLowerCase();
  const possible = FORMATTERS.filter((formatter) =>
    formatter.extensions.has(extension),
  );
  if (possible.length === 0) return undefined;
  const folders = foldersAbove(path, workspace);
  for (const [index, folder] of folders.entries())
    for (const formatter of possible) {
      if (!(await formatter.isUsedIn(folder))) continue;
      const program = await programOf(formatter, folders.slice(index));
      if (program)
        return {
          name: formatter.name,
          folder,
          command: [program, ...formatter.args(path)],
        };
    }
  return undefined;
}

const quoted = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`;

type Limits = Pick<ToolContext, "signal" | "timeoutMs">;

/**
 * The formatted text, or undefined if there is none. Formatters and their settings
 * are code of the project, and nobody approved running it. So it can change
 * nothing: it gets the text, and all that counts is what it prints.
 */
async function formatText(
  text: string,
  { folder, command }: FoundFormatter,
  workspace: string,
  { signal, timeoutMs }: Limits,
): Promise<string | undefined> {
  const { child, cleanUp } = await spawnSandboxedCommand(
    `cd ${quoted(folder)} && exec ${command.map(quoted).join(" ")}`,
    workspace,
    {
      PATH: Bun.env.PATH ?? DEFAULT_PATH,
      HOME: "/var/empty",
      LANG: "en_US.UTF-8",
      BUN_OPTIONS: "--no-env-file",
    },
    false,
    { readOnly: true, input: text },
  );
  const stopped = Promise.withResolvers<void>();
  let isStopped = false;
  const stop = (): void => {
    isStopped = true;
    stopped.resolve();
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  };
  const timer = setTimeout(stop, Math.min(timeoutMs, MAX_WAIT_MS));
  if (signal?.aborted) stop();
  else signal?.addEventListener("abort", stop, { once: true });
  let output = "";
  try {
    const [exitCode] = await Promise.all([
      child.exited,
      readPipe(child.stdout, stopped.promise, (part) => {
        output += part;
        if (output.length > 2 * MAX_CHARS) stop();
      }),
      readPipe(child.stderr, stopped.promise, () => undefined),
    ]);
    const isUsable = exitCode === 0 && !isStopped && output.trim() !== "";
    return isUsable ? output : undefined;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
    stop();
    await cleanUp();
  }
}

export type Change = {
  /** The real path. */
  path: string;
  /** Undefined for a new file. */
  before: string | undefined;
  after: string;
};

/** `by` is the formatter, if it changed anything. */
export type Formatted = { text: string; by?: string };

/**
 * Formats a file that a tool has just changed, the way its project does it. A file
 * that was not formatted before stays as it is, or a small edit would change all
 * of it. Never fails: the change itself has been made already.
 */
export async function formatChangedFile(
  { path, before, after }: Change,
  { files, ...limits }: Limits & Pick<ToolContext, "files">,
): Promise<Formatted> {
  const unchanged: Formatted = { text: after };
  if (Bun.env.FORMAT_EDITS?.trim().toLowerCase() === "off") return unchanged;
  if (after.length > MAX_CHARS || after.startsWith(BYTE_ORDER_MARK))
    return unchanged;
  try {
    const workspace = await realpath(process.cwd());
    const formatter = await findFormatter(path, workspace);
    if (!formatter) return unchanged;
    const format = (text: string) =>
      formatText(text, formatter, workspace, limits);
    // Also while an edit leaves the file broken, so that it is formatted once
    // the next edit has repaired it.
    if (!before?.trim()) files?.formatted.add(path);
    const isKnown = !before?.trim() || files?.formatted.has(path);
    const [earlier, text] = await Promise.all([
      isKnown ? before : format(before!),
      format(after),
    ]);
    if (!isKnown && earlier !== before) return unchanged;
    files?.formatted.add(path);
    if (text === undefined || text === after) return unchanged;
    // The user may have saved it in the meantime.
    if ((await textOf(path)) !== after) return unchanged;
    await writeAtomically(path, text);
    return { text, by: formatter.name };
  } catch (error) {
    logEvent("warn", "format.failed", path, { error: errorMessage(error) });
    return unchanged;
  }
}
