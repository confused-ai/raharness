import { readFileSync, statSync } from "node:fs";
import { lstat, mkdir, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { logFiles } from "../logger";
import { historyFolder, isWithin, userFolder } from "../paths";
import { gitFolderOf } from "../storage/git-branch";

/** Looking at more would take longer than most commands do. */
const MAX_ENTRIES = 50_000;
/** They only grow with changes that show elsewhere, and hold very many files. */
const GIT_DATA = new Set(["objects", "lfs"]);
/** Made by the harness before a command, so they are no change. */
const HARNESS_FOLDERS = [".harness", ".harness/home", ".harness/tmp"];

/** Some systems round the time of a change down, by up to this much. */
const CLOCK_STEP_MS = 4;

class NoState extends Error {}

/** The folder of the repository that a folder is in, or the folder itself. */
function projectRoot(workspace: string): string {
  for (let folder = workspace; ; folder = dirname(folder)) {
    try {
      statSync(join(folder, ".git"));
      return folder;
    } catch {
      if (dirname(folder) === folder) return workspace;
    }
  }
}

/** Where git keeps its data: elsewhere for a worktree, and then in two places. */
function gitFolders(root: string): string[] {
  try {
    const own = gitFolderOf(root);
    try {
      const shared = readFileSync(join(own, "commondir"), "utf8").trim();
      return [own, resolve(own, shared)];
    } catch {
      return [own];
    }
  } catch {
    return [];
  }
}

/** Files that the harness writes itself, while agents work. */
function isOwnFile(root: string): (path: string) => boolean {
  const history = historyFolder();
  const own = new Set([
    join(root, ".harness/output"),
    userFolder(),
    join(history, "sessions"),
    ...logFiles(),
  ]);
  return (path) =>
    own.has(path) ||
    (dirname(path) === history && /^raharness[.-]/.test(basename(path)));
}

/**
 * The first command in a workspace makes the folders of the harness, which would
 * look like a change by the command. Call this before the time that counts.
 */
export async function makeHarnessFolder(workspace: string): Promise<void> {
  const [name] = HARNESS_FOLDERS;
  const made = await mkdir(join(workspace, name!), { recursive: true });
  if (made) await Bun.sleep(2 * CLOCK_STEP_MS);
}

/**
 * One short text for everything that a command in the workspace can see: it
 * changes with every change to a file, whoever made it. Looks only at the
 * details of files, not into them. A project in a larger repository depends on
 * the rest of it too, and links can lead further. Undefined if that is too much
 * to look at, or if something has changed since the given time.
 */
export async function workspaceState(
  workspace: string,
  unchangedSince = Infinity,
): Promise<string | undefined> {
  const root = projectRoot(workspace);
  const git = gitFolders(root);
  const isOwn = isOwnFile(workspace);
  const quiet = new Set(HARNESS_FOLDERS.map((name) => join(workspace, name)));
  const entries: string[] = [];
  const visited = new Set<string>();

  const isGitData = (path: string): boolean =>
    GIT_DATA.has(basename(path)) &&
    (path.includes("/.git/") || git.includes(dirname(path)));

  const add = (entry: string): void => {
    if (entries.push(entry) > MAX_ENTRIES) throw new NoState();
  };

  /** The time of the last change cannot be set back, unlike that of the contents. */
  const addFile = async (path: string, follow: boolean): Promise<void> => {
    const { ino, size, ctimeMs, mode } = await (follow ? stat : lstat)(path);
    if (ctimeMs >= unchangedSince - CLOCK_STEP_MS) throw new NoState();
    add(`${path}\0${ino} ${size} ${ctimeMs} ${mode}`);
  };

  /** The time of a folder shows that something was added or removed. */
  const checkFolder = async (path: string): Promise<void> => {
    if (unchangedSince === Infinity || quiet.has(path)) return;
    if ((await stat(path)).ctimeMs >= unchangedSince - CLOCK_STEP_MS)
      throw new NoState();
  };

  const visitLink = async (path: string): Promise<void> => {
    await addFile(path, false);
    const target = await realpath(path);
    if (isWithin(root, target)) return;
    if ((await stat(target)).isDirectory()) await visit(target);
    else await addFile(target, true);
  };

  const visit = async (folder: string): Promise<void> => {
    if (visited.has(folder)) return;
    visited.add(folder);
    await checkFolder(folder);
    const found = await readdir(folder, { withFileTypes: true });
    await Promise.all(
      found.map(async (entry) => {
        const path = join(folder, entry.name);
        if (isOwn(path)) return;
        try {
          if (entry.isSymbolicLink()) await visitLink(path);
          else if (!entry.isDirectory()) await addFile(path, false);
          else {
            if (!quiet.has(path)) add(`${path}/`);
            if (!isGitData(path)) await visit(path);
          }
        } catch (error) {
          if (error instanceof NoState) throw error;
          // Gone since it was listed, not readable, or a link to nowhere.
          add(`${path}\0?`);
        }
      }),
    );
  };

  try {
    await visit(root);
    for (const folder of git) if (!isWithin(root, folder)) await visit(folder);
  } catch {
    return undefined;
  }
  return new Bun.CryptoHasher("sha256")
    .update(entries.sort().join("\n"))
    .digest("hex");
}
