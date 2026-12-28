import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, relative, resolve } from "node:path";
import { isSecretFileName } from "../secrets";
import { IgnoreRules } from "./ignored";

/** Folders that are read before it is their turn. */
const MAX_AHEAD = 16;
const SKIPPED_FOLDERS = new Set([".git", "node_modules", ".harness"]);

type Next = {
  path: string;
  isFolder: boolean;
  above: IgnoreRules;
  entries?: Promise<Dirent[]>;
};

/** Never fails: what cannot be read has nothing to show. */
const entriesOf = (path: string): Promise<Dirent[]> =>
  readdir(path, { withFileTypes: true }).catch(() => []);

/** What a folder has in it, in alphabetical order. */
async function visibleIn(
  { path, above, entries: read }: Next,
  onIgnored?: () => void,
): Promise<Next[]> {
  const entries = await (read ?? entriesOf(path));
  const rules = entries.some(({ name }) => name === ".gitignore")
    ? await above.in(path)
    : above;
  const visible: Next[] = [];
  for (const entry of entries) {
    const isFolder = entry.isDirectory();
    if (
      isFolder ? SKIPPED_FOLDERS.has(entry.name.toLowerCase()) : !entry.isFile()
    )
      continue;
    const inner = resolve(path, entry.name);
    if (rules.ignores(inner, isFolder)) onIgnored?.();
    else visible.push({ path: inner, isFolder, above: rules });
  }
  return visible.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/**
 * Files below a folder in alphabetical order, without following links and
 * without what a .gitignore lists. `onIgnored` is called when that left out
 * something.
 */
export async function* filesIn(
  folder: string,
  onIgnored?: () => void,
): AsyncGenerator<string> {
  const above = await IgnoreRules.above(folder);
  const pending: Next[] = [{ path: folder, isFolder: true, above }];
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { path } = next;
    if (!next.isFolder) {
      yield path;
      continue;
    }
    // The last one is taken first.
    for (const inner of (await visibleIn(next, onIgnored)).reverse())
      pending.push(inner);
    for (const soon of pending.slice(-MAX_AHEAD))
      if (soon.isFolder) soon.entries ??= entriesOf(soon.path);
  }
}

/**
 * A line for each folder with the names in it, those close to the top first. Of
 * a folder whose names do not fit in what is left of `maxChars`, only their
 * number is given. Empty if that already goes for the top. Leaves out the same
 * as `filesIn`, and files with secrets.
 */
export async function outlineOf(
  folder: string,
  maxChars: number,
): Promise<string[]> {
  const lines: string[] = [];
  let left = maxChars;
  const above = await IgnoreRules.above(folder);
  const pending: Next[] = [{ path: folder, isFolder: true, above }];
  // Folders are added on the way.
  for (const next of pending) {
    const inner = (await visibleIn(next)).filter(
      ({ path, isFolder }) => isFolder || !isSecretFileName(basename(path)),
    );
    if (inner.length === 0) continue;
    const names = inner
      .map(({ path, isFolder }) => basename(path) + (isFolder ? "/" : ""))
      .join(", ");
    const isTop = next.path === folder;
    const name = isTop ? "" : `${relative(folder, next.path)}/: `;
    if (names.length > left) {
      if (isTop) return [];
      lines.push(`${name}${inner.length} entries`);
      continue;
    }
    left -= names.length;
    lines.push(name + names);
    pending.push(...inner.filter(({ isFolder }) => isFolder));
  }
  return lines;
}
