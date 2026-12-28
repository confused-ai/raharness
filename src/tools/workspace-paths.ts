import { lstat, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { errorCode } from "../errors";
import { isWithin, settingsPaths } from "../paths";

function assertWithin(root: string, path: string, what = "File path"): void {
  if (!isWithin(root, path))
    throw new Error(`${what} must stay inside the current working directory.`);
}

function isInGitFolder(root: string, path: string): boolean {
  return relative(root, path)
    .split(sep)
    .some((part) => part.toLowerCase() === ".git");
}

/** The real path of something of which the last parts may not exist yet. */
export async function realPathOf(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
    return join(await realPathOf(dirname(path)), basename(path));
  }
}

export async function resolveReadPath(inputPath: string): Promise<string> {
  const root = await realpath(process.cwd());
  const target = await realpath(resolve(root, inputPath));
  assertWithin(root, target);
  // Reading a pipe or device could wait forever.
  if (!(await stat(target)).isFile())
    throw new Error("Path is not a regular file.");
  return target;
}

/** The real path of a file to change, or of one to create. */
export async function resolveWritePath(inputPath: string): Promise<string> {
  const root = await realpath(process.cwd());
  const target = resolve(root, inputPath);
  assertWithin(root, target);
  const parent = await realPathOf(dirname(target));
  assertWithin(root, parent);
  // Git runs hooks and commands named in these files outside the sandbox.
  if (isInGitFolder(root, target) || isInGitFolder(root, parent))
    throw new Error("Files inside .git cannot be changed.");
  const realTarget = join(parent, basename(target));
  // The case of a name makes no difference on macOS.
  for (const settings of await settingsPaths())
    if (isWithin(settings.toLowerCase(), realTarget.toLowerCase()))
      throw new Error("The harness's own settings cannot be changed by tools.");
  try {
    if ((await lstat(target)).isSymbolicLink())
      throw new Error("Writing through symbolic links is not allowed.");
    const existing = await realpath(target);
    assertWithin(root, existing);
    return existing;
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  return realTarget;
}

/** The real path of a file or folder, which may not exist yet, in which files will change. */
export async function resolveArea(inputPath: string): Promise<string> {
  const root = await realpath(process.cwd());
  const area = await realPathOf(resolve(root, inputPath));
  assertWithin(root, area);
  return area;
}

/** Whether one of the paths is the other, or in it. */
export function overlap(one: string, other: string): boolean {
  // macOS ignores case and Unicode form.
  const [a, b] = [one, other].map((path) =>
    path.normalize("NFC").toLowerCase(),
  );
  return isWithin(a, b) || isWithin(b, a);
}

export async function resolveSearchPath(
  inputPath = ".",
): Promise<{ root: string; start: string }> {
  const root = await realpath(process.cwd());
  const start = await realpath(resolve(root, inputPath));
  assertWithin(root, start, "Search path");
  if (isInGitFolder(root, start))
    throw new Error("Files inside .git cannot be searched.");
  return { root, start };
}
