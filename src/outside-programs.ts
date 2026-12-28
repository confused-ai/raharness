import { realpathSync } from "node:fs";
import { delimiter, isAbsolute } from "node:path";
import { isWithin } from "./paths";

const DEFAULT_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

/** Undefined if there is no such file. */
function realPathOf(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

/** Whether commands could have written it: they may change the whole workspace. */
function isInWorkspace(workspace: string, path: string): boolean {
  const root = realPathOf(workspace) ?? workspace;
  return [path, realPathOf(path) ?? path].some(
    (place) => isWithin(workspace, place) || isWithin(root, place),
  );
}

/**
 * The user's PATH for programs that run outside the sandbox. It leaves out the
 * folders of the workspace, such as node_modules/.bin, which `bun run` and others
 * put first: a command could place a program with a known name in there.
 */
export function outsidePath(
  workspace = process.cwd(),
  path = Bun.env.PATH ?? DEFAULT_PATH,
): string {
  return path
    .split(delimiter)
    .filter((folder) => isAbsolute(folder) && !isInWorkspace(workspace, folder))
    .join(delimiter);
}

/** Where a program is that runs outside the sandbox. Never one in the workspace. */
export function findProgram(
  name: string,
  workspace = process.cwd(),
  path?: string,
): string | undefined {
  const file = Bun.which(name, { PATH: outsidePath(workspace, path) });
  return file && !isInWorkspace(workspace, file) ? file : undefined;
}
