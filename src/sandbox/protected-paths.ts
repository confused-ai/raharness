import type { Dirent } from "node:fs";
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { mapWithLimit } from "../concurrency";
import { isWithin, settingsPaths } from "../paths";
import { isSecretFileName } from "../secrets";

/** Folders read at the same time. */
const MAX_PARALLEL_READS = 32;

// Git runs hooks, and commands named in its configuration, outside the sandbox
// the next time the user runs git. Commands may commit, but not change these.
export const GIT_CONTROL_PATHS =
  "((modules|worktrees)/(.+/)?)?(hooks(/.*)?|config|config[.]worktree|commondir|gitdir)";
const GIT_CONTROL_PATH = new RegExp(`/[.]git/${GIT_CONTROL_PATHS}$`, "i");

export type ProtectedPaths = {
  /** Real paths of secret files, including those reached through links. */
  secrets: string[];
  /** Existing git folders, and the files and folders in them that commands must not change. */
  gitFolders: string[];
  gitControl: string[];
  /** The harness's own settings, if they are in the workspace. */
  settings: string[];
};

/** A folder outside the workspace that commands can read, but not change. */
export type ReadableFolder = {
  path: string;
  realPath: string;
  /** Real paths of the secret files in it, which stay hidden. */
  secrets: string[];
};

/** What the names in a folder say. */
type FolderScan = {
  /** Files with the name of a secret one, or links with such a name. */
  secretNames: string[];
  gitFolders: string[];
  gitControl: string[];
  folders: string[];
};

/** Details of a folder that change with every name added to it or removed. */
type Remembered = { state: string; scan: FolderScan };

/**
 * Times can be this coarse on some disks. A folder that changed so recently could
 * change again without a sign of it, so it is not remembered.
 */
const SETTLED_MS = 2_000;
/** Most folders have nothing of interest in them, and there can be very many. */
const NOTHING: FolderScan = {
  secretNames: [],
  gitFolders: [],
  gitControl: [],
  folders: [],
};
/** The folders found by the last scan of each workspace. */
const remembered = new Map<string, Map<string, Remembered>>();

/** The real path of a secret file, if commands could reach it in the workspace. */
async function secretTarget(
  workspace: string,
  path: string,
): Promise<string | undefined> {
  const target = await realpath(path).catch(() => undefined);
  if (!target || !isWithin(workspace, target)) return undefined;
  return (await lstat(target)).isFile() ? target : undefined;
}

/** Undefined if a later change to the folder might not show. */
async function stateOf(folder: string): Promise<string | undefined> {
  const info = await stat(folder, { bigint: true }).catch(() => undefined);
  if (!info || info.ctimeMs <= 0n) return undefined;
  if (Date.now() - Number(info.ctimeMs) < SETTLED_MS) return undefined;
  const { dev, ino, ctimeNs, mtimeNs, size, nlink } = info;
  return [dev, ino, ctimeNs, mtimeNs, size, nlink].join(" ");
}

/** Reads a folder, unless it is the same as when it was last read. */
async function scanFolder(
  folder: string,
  before: Remembered | undefined,
): Promise<{ scan: FolderScan; state?: string }> {
  // First, so that a change while the folder is read shows the next time.
  const state = await stateOf(folder);
  if (state !== undefined && state === before?.state) return before;
  try {
    const scan = scanEntries(
      folder,
      await readdir(folder, { withFileTypes: true }),
    );
    return { scan, state };
  } catch {
    // Commands run as the same user, so they cannot open such a folder either.
    // Not remembered: it could be readable the next time.
    return { scan: NOTHING };
  }
}

function scanEntries(folder: string, entries: Dirent[]): FolderScan {
  const found: FolderScan = {
    secretNames: [],
    gitFolders: [],
    gitControl: [],
    folders: [],
  };
  for (const entry of entries) {
    const path = resolve(folder, entry.name);
    if (entry.name.toLowerCase() === ".git")
      (entry.isDirectory() ? found.gitFolders : found.gitControl).push(path);
    else if (GIT_CONTROL_PATH.test(path)) {
      found.gitControl.push(path);
      continue;
    }
    if (entry.isDirectory()) found.folders.push(path);
    else if (isSecretFileName(entry.name)) found.secretNames.push(path);
  }
  return Object.values(found).some((paths) => paths.length > 0)
    ? found
    : NOTHING;
}

/** Leaves out what is in the workspace: commands can use that anyway. */
export async function findReadableFolders(
  workspace: string,
  paths: string[] = [],
): Promise<ReadableFolder[]> {
  const folders = await Promise.all(
    paths.map(async (path) => {
      const realPath = await realpath(path);
      if (isWithin(workspace, realPath)) return [];
      const { secrets } = await findProtectedPaths(realPath);
      return [{ path, realPath, secrets }];
    }),
  );
  return folders.flat();
}

/** Goes down one level at a time, so parents are always listed before children. */
export async function findProtectedPaths(
  workspace: string,
): Promise<ProtectedPaths> {
  const secrets = new Set<string>();
  const gitFolders: string[] = [];
  const gitControl: string[] = [];
  const before = remembered.get(workspace);
  const now = new Map<string, Remembered>();
  let level = [workspace];
  while (level.length > 0) {
    const found = await mapWithLimit(level, MAX_PARALLEL_READS, (folder) =>
      scanFolder(folder, before?.get(folder)),
    );
    for (const [index, { scan, state }] of found.entries())
      if (state !== undefined) now.set(level[index], { scan, state });
    const scans = found.map(({ scan }) => scan);
    // Every time: a link can lead to another file without a change here.
    const targets = await mapWithLimit(
      scans.flatMap(({ secretNames }) => secretNames),
      MAX_PARALLEL_READS,
      (path) => secretTarget(workspace, path),
    );
    for (const target of targets) if (target) secrets.add(target);
    for (const scan of scans) {
      gitFolders.push(...scan.gitFolders);
      gitControl.push(...scan.gitControl);
    }
    level = scans.flatMap(({ folders }) => folders);
  }
  remembered.set(workspace, now);
  const settings = (await settingsPaths()).filter((path) =>
    isWithin(workspace, path),
  );
  return { secrets: [...secrets], gitFolders, gitControl, settings };
}
