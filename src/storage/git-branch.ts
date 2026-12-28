import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { printable } from "../printable";

const MAX_GIT_FILE_BYTES = 4_096;

function readGitFile(path: string): string {
  const details = statSync(path);
  // A pipe would block forever.
  if (!details.isFile() || details.size > MAX_GIT_FILE_BYTES)
    throw new Error("Not git.");
  return readFileSync(path, "utf8");
}

/** In worktrees and submodules, .git is a file that names the real folder. */
export function gitFolderOf(folder: string): string {
  const path = join(folder, ".git");
  return statSync(path).isDirectory()
    ? path
    : resolve(folder, readGitFile(path).replace("gitdir:", "").trim());
}

/** Reads git's own files: running git here could run commands from its config. */
export function gitBranch(workspace: string): string | undefined {
  for (let folder = workspace; ; folder = dirname(folder)) {
    try {
      const head = readGitFile(join(gitFolderOf(folder), "HEAD"));
      const branch = /^ref: refs\/heads\/(.+)/.exec(head);
      return branch ? printable(branch[1]) : undefined;
    } catch {
      if (dirname(folder) === folder) return undefined;
    }
  }
}
