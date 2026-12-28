import { lstat, mkdtemp, readdir, realpath, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { errorMessage } from "../errors";
import { isWithin } from "../paths";
import { outsidePath } from "../outside-programs";
import { findGit } from "../storage/git-store";
import { SKILL_FILE } from "./load";

const DOWNLOAD_TIMEOUT_MS = 60_000;
/** Collections keep their skills in folders such as skills/<group>/<name>. */
const MAX_DEPTH = 5;
const MAX_FOLDERS = 5_000;
const HIDDEN_FOLDERS = new Set([".agents", ".claude"]);

/** Where skills can be copied from. */
export type SkillSource =
  | { kind: "folder"; folder: string }
  | {
      kind: "git";
      url: string;
      name: string;
      branch?: string;
      /** A folder in the repository. Default: all of it. */
      path?: string;
    };

const withoutSkillFile = (path: string): string =>
  path.replace(/(^|\/)SKILL\.md$/i, "").replace(/\/+$/, "");

function gitHubSource(path: string): SkillSource | undefined {
  const [owner, repository, ...rest] = path.split("/").filter(Boolean);
  if (!owner || !repository) return undefined;
  const name = repository.replace(/\.git$/, "");
  if (![owner, name].every((part) => /^\w[\w.-]*$/.test(part)))
    return undefined;
  // As in the address of a folder on the website.
  const [view, branch, ...folders] = rest;
  const isPage = (view === "tree" || view === "blob") && branch;
  const inside = withoutSkillFile((isPage ? folders : rest).join("/"));
  return {
    kind: "git",
    url: `https://github.com/${owner}/${name}.git`,
    name,
    ...(isPage && { branch }),
    ...(inside && { path: inside }),
  };
}

/** Undefined if the text is no source of skills. */
export function parseSkillSource(text: string): SkillSource | undefined {
  if (/^(~|\.\.?)?(\/|$)/.test(text) && text !== "")
    return {
      kind: "folder",
      folder: withoutSkillFile(resolve(text.replace(/^~(?=\/|$)/, homedir()))),
    };
  const address = text.replace(
    /^(www\.)?github\.com\//i,
    "https://github.com/",
  );
  if (!URL.canParse(address)) return gitHubSource(address);
  const { protocol, hostname, pathname, username, password } = new URL(address);
  // Others would send the content without encryption, or run a program.
  if (protocol !== "https:") return undefined;
  // The address is shown, and kept in the history of what was typed.
  if (username || password) return undefined;
  if (/^(www\.)?github\.com$/i.test(hostname))
    return gitHubSource(decodeURIComponent(pathname));
  const name = basename(pathname).replace(/\.git$/, "");
  return name ? { kind: "git", url: address, name } : undefined;
}

/** Downloads a repository without its history. */
async function clone(
  { url, branch }: Extract<SkillSource, { kind: "git" }>,
  folder: string,
  signal: AbortSignal,
): Promise<void> {
  const workspace = await realpath(process.cwd());
  const git = findGit(workspace);
  if (!git) throw new Error("Git is not installed.");
  const settings = [
    // Links become plain text files, so that nothing can follow them.
    "core.symlinks=false",
    "core.hooksPath=/dev/null",
    "protocol.allow=never",
    "protocol.https.allow=always",
  ];
  const child = Bun.spawn(
    [
      git,
      ...settings.flatMap((setting) => ["-c", setting]),
      "clone",
      "--quiet",
      "--depth=1",
      "--no-tags",
      "--template=",
      ...(branch ? [`--branch=${branch}`] : []),
      "--",
      url,
      folder,
    ],
    {
      cwd: tmpdir(),
      env: {
        PATH: outsidePath(workspace),
        HOME: Bun.env.HOME,
        GIT_TERMINAL_PROMPT: "0",
        GIT_LFS_SKIP_SMUDGE: "1",
      },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      ]),
    },
  );
  const [problem, exitCode] = await Promise.all([
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (signal.aborted) throw new Error("Stopped.");
  if (/could not read Username|Repository not found/i.test(problem))
    throw new Error(
      `There is no repository ${url}, or it is private and Git has no access to it.`,
    );
  if (exitCode !== 0)
    throw new Error(
      `${url} could not be downloaded: ${problem.trim().slice(-300) || "it took too long."}`,
    );
}

export type OpenedSource = {
  /** Holds the skills. */
  root: string;
  /** What the skill is called if it lies in the root and does not say so. */
  name: string;
  close: () => Promise<void>;
};

export async function openSkillSource(
  source: SkillSource,
  signal: AbortSignal,
  download = clone,
): Promise<OpenedSource> {
  if (source.kind === "folder") {
    const root = await realpath(source.folder).catch(() => undefined);
    if (!root || !(await stat(root)).isDirectory())
      throw new Error(`There is no folder ${source.folder}.`);
    return { root, name: basename(root), close: async () => undefined };
  }
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "raharness-skill-")),
  );
  const close = () => rm(temporary, { recursive: true, force: true });
  try {
    const repository = join(temporary, "repository");
    await download(source, repository, signal);
    const { path = "", name } = source;
    const root = await realpath(join(repository, path)).catch(() => undefined);
    if (
      !root ||
      !isWithin(repository, root) ||
      !(await stat(root)).isDirectory()
    )
      throw new Error(`${source.url} has no folder ${path}.`);
    return { root, name: path ? basename(path) : name, close };
  } catch (error) {
    await close();
    throw new Error(errorMessage(error));
  }
}

/** The folders with such a file, wherever they are. Links are not followed. */
export async function findFoldersWith(
  name: string,
  root: string,
  signal: AbortSignal,
): Promise<string[]> {
  const found: string[] = [];
  let visited = 0;
  const visit = async (folder: string, depth: number): Promise<void> => {
    if (signal.aborted) throw new Error("Stopped.");
    if (++visited > MAX_FOLDERS)
      throw new Error(
        "There are too many folders to search. Name the folder that you want itself.",
      );
    const file = await lstat(join(folder, name)).catch(() => undefined);
    if (file?.isFile()) {
      found.push(folder);
      return;
    }
    if (depth === MAX_DEPTH) return;
    const entries = await readdir(folder, { withFileTypes: true }).catch(
      () => [],
    );
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1)))
      if (
        entry.isDirectory() &&
        entry.name !== "node_modules" &&
        (!entry.name.startsWith(".") || HIDDEN_FOLDERS.has(entry.name))
      )
        await visit(join(folder, entry.name), depth + 1);
  };
  await visit(root, 0);
  return found;
}

export const findSkillFolders = (
  root: string,
  signal: AbortSignal,
): Promise<string[]> => findFoldersWith(SKILL_FILE, root, signal);
