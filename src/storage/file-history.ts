import {
  copyFile,
  lstat,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { mapWithLimit } from "../concurrency";
import { logFiles } from "../logger";
import {
  fileHistoryFolder,
  historyFolder,
  isWithin,
  userFolder,
} from "../paths";
import { isSecretFileName } from "../secrets";
import { GitError, GitStore, findGit, type GitOptions } from "./git-store";

const MAX_FILE_BYTES = 10_000_000;
const MAX_FILES = 50_000;
const MAX_PARALLEL_READS = 32;
const MAX_NESTED_PROJECTS = 5;
const DAY_MS = 86_400_000;
/** Older versions may be gone. */
export const KEEP_VERSIONS_MS = 14 * DAY_MS;
const KEEP_STORES_MS = 30 * DAY_MS;

/** The files of the workspace at one time. */
export type Snapshot = {
  /** The same for the same files. */
  tree: string;
  /** Files that are not in it, with what shows whether they have changed. */
  skipped: Record<string, string>;
};

export type FileChange = {
  path: string;
  kind: "added" | "changed" | "deleted";
};

async function modifiedAt(path: string): Promise<number> {
  return (await stat(path).catch(() => undefined))?.mtimeMs ?? 0;
}

/**
 * Git compares the time of the index with those of the files to find changes, so
 * a copy must not look newer. Rounding down only makes it look more closely.
 */
async function copyIndex(from: string, to: string): Promise<void> {
  const { mtimeMs } = await stat(from);
  await copyFile(from, to);
  const time = Math.floor(mtimeMs / 1_000);
  await utimes(to, time, time);
}

/**
 * Versions of the files of a workspace, to compare them and to go back to one.
 * They are kept outside the project. Ignored files, secret files and very large
 * files are left out. A new version costs as much as the files that changed.
 */
export class FileHistory {
  /** One after another, since they share an index. */
  private queue: Promise<unknown> = Promise.resolve();
  private isTidied = false;
  /** Not tried again, as it may have taken long to fail. */
  private failure: unknown;

  private constructor(
    private readonly workspace: string,
    private readonly store: GitStore,
    /** Only for this process: another harness may work in the same folder. */
    private readonly index: string,
  ) {}

  /** Throws an error for the user if this folder cannot have a history. */
  static async open(
    workspace: string,
    parent = fileHistoryFolder(),
  ): Promise<FileHistory> {
    const root = await realpath(workspace);
    const settings = await realpath(userFolder()).catch(userFolder);
    if (isWithin(root, settings) || isWithin(root, parent))
      throw new Error(
        "The versions of files are only kept in a project folder, not in your home folder.",
      );
    const git = findGit(root);
    if (!git) throw new Error("Git is not installed.");
    const folder = join(parent, Bun.hash(root).toString(36));
    const store = new GitStore(git, root, folder);
    await store.create();
    const index = join(folder, `index-${crypto.randomUUID()}`);
    // Without it, the first version takes longer.
    await copyIndex(join(folder, "index"), index).catch(() => undefined);
    return new FileHistory(root, store, index);
  }

  /** `written` are files to include even if the project ignores them. */
  snapshot(written: Iterable<string> = []): Promise<Snapshot> {
    const paths = [...written];
    return this.inTurn(async () => {
      if (this.failure !== undefined) throw this.failure;
      try {
        return await this.saveOrRepair(paths);
      } catch (error) {
        this.failure = error;
        throw error;
      }
    });
  }

  /** Adds files, as they are now, to an earlier version that lacks them. */
  addTo(snapshot: Snapshot, paths: string[]): Promise<Snapshot> {
    return this.withIndexOf(snapshot.tree, async (options) => {
      const skipped = await this.addFiles(paths, options);
      const tree = await this.store.writeTree(options);
      await this.keep(tree);
      return { tree, skipped: { ...snapshot.skipped, ...skipped } };
    });
  }

  /** Whether the project ignores a file, so that only `written` includes it. */
  async isIgnored(path: string): Promise<boolean> {
    const args = ["check-ignore", "--quiet", "--no-index", "--", path];
    return this.store.run(args, { index: this.index }).then(
      () => true,
      () => false,
    );
  }

  async changes(from: string, to: string): Promise<FileChange[]> {
    if (from === to) return [];
    const output = await this.store.run(
      ["diff-tree", "-r", "-z", "--no-renames", "--name-status", from, to],
      { index: this.index },
    );
    const parts = output.split("\0");
    const kinds = { A: "added", D: "deleted" } as const;
    const changes: FileChange[] = [];
    for (let index = 0; index + 1 < parts.length; index += 2)
      changes.push({
        path: parts[index + 1],
        kind: kinds[parts[index] as "A" | "D"] ?? "changed",
      });
    return changes;
  }

  /** What was in a text file. Undefined if it is not in that version. */
  async read(tree: string, path: string): Promise<string | undefined> {
    return this.store
      .run(["cat-file", "blob", `${tree}:${path}`], { index: this.index })
      .catch(() => undefined);
  }

  /**
   * Follows files that are gone by what was in them: `moved` counts those that
   * are now somewhere else, and `lost` names those that are nowhere.
   */
  async gone(
    from: string,
    to: string,
  ): Promise<{ moved: number; lost: string[] }> {
    if (from === to) return { moved: 0, lost: [] };
    const options = { index: this.index };
    const parts = (
      await this.store.run(
        ["diff-tree", "-r", "-z", "--no-renames", "--diff-filter=D", from, to],
        options,
      )
    ).split("\0");
    if (parts.length < 2) return { moved: 0, lost: [] };
    const kept = new Set(
      (await this.store.run(["ls-tree", "-r", "-z", to], options))
        .split("\0")
        .map((entry) => entry.split(/[ \t]/)[2]),
    );
    const lost: string[] = [];
    let moved = 0;
    for (let index = 0; index + 1 < parts.length; index += 2)
      if (kept.has(parts[index]!.split(" ")[2])) moved++;
      else lost.push(parts[index + 1]!);
    return { moved, lost };
  }

  /**
   * Makes files what they were in `tree`. `changes` are those from the version of
   * now to `tree`. Returns the files that could not be brought back.
   */
  restore(tree: string, changes: FileChange[]): Promise<string[]> {
    return this.withIndexOf(tree, async (options) => {
      const failed: string[] = [];
      for (const { path, kind } of changes)
        if (kind === "deleted" && !(await this.remove(path))) failed.push(path);
      const paths = changes
        .filter(({ kind }) => kind !== "deleted")
        .map(({ path }) => path);
      if (paths.length > 0)
        await this.store.run(["checkout-index", "--force", "-z", "--stdin"], {
          ...options,
          paths,
        });
      return failed;
    });
  }

  /** The part of the index that belongs to this process. */
  async close(): Promise<void> {
    await this.inTurn(() => rm(this.index, { force: true }));
  }

  private inTurn<T>(action: () => Promise<T>): Promise<T> {
    const result = this.queue.then(action);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private withIndexOf<T>(
    tree: string,
    action: (options: GitOptions) => Promise<T>,
  ): Promise<T> {
    const options = { index: `${this.index}-other` };
    return this.inTurn(async () => {
      try {
        await this.store.run(["read-tree", tree], options);
        return await action(options);
      } finally {
        await rm(options.index, { force: true });
      }
    });
  }

  private async saveOrRepair(written: string[]): Promise<Snapshot> {
    try {
      return await this.save(written);
    } catch (error) {
      if (!(error instanceof GitError)) throw error;
      // The index may be damaged, or name versions that are gone by now.
      for (const path of [this.index, `${this.index}.lock`])
        await rm(path, { force: true });
      return this.save(written);
    }
  }

  private async save(written: string[]): Promise<Snapshot> {
    const options = { index: this.index };
    const paths = await this.changedPaths(await this.store.changed(options));
    if (paths.length > MAX_FILES)
      throw new Error(
        `This folder has over ${MAX_FILES} files that are not ignored.`,
      );
    const skipped = await this.addFiles([...paths, ...written], options);
    const tree = await this.store.writeTree(options);
    await this.keep(tree);
    if (paths.length > 0) await this.shareIndex();
    if (!this.isTidied) {
      this.isTidied = true;
      // Only saves space, so nobody waits for it or hears of a failure.
      void this.inTurn(() => this.tidy()).catch(() => undefined);
    }
    return { tree, skipped };
  }

  /** What the harness writes while it works is not a change to the project. */
  private isOfHarness(path: string): boolean {
    const file = join(this.workspace, path);
    const history = historyFolder();
    return (
      logFiles().includes(file) ||
      (isWithin(history, file) && !isWithin(history, this.workspace))
    );
  }

  /** Looks into git projects inside the workspace, of which git lists the folder. */
  private async changedPaths(listed: string[], depth = 0): Promise<string[]> {
    const paths = listed.filter(
      (path) => !path.endsWith("/") && !this.isOfHarness(path),
    );
    for (const project of listed.filter((path) => path.endsWith("/"))) {
      if (depth >= MAX_NESTED_PROJECTS) continue;
      const inside = await this.store.changed({
        index: `${this.index}-none`,
        folder: join(this.workspace, project),
      });
      const names = inside.map((path) => project + path);
      for (const path of await this.changedPaths(names, depth + 1))
        paths.push(path);
    }
    return paths;
  }

  /** Returns the files that must not be kept. */
  private async addFiles(
    paths: string[],
    options: GitOptions,
  ): Promise<Record<string, string>> {
    const skipped: Record<string, string> = {};
    const kept: string[] = [];
    const found = await mapWithLimit(paths, MAX_PARALLEL_READS, (path) =>
      lstat(join(this.workspace, path)).catch(() => undefined),
    );
    for (const [index, path] of paths.entries()) {
      const details = found[index];
      if (
        isSecretFileName(basename(path)) ||
        (details?.isFile() && details.size > MAX_FILE_BYTES)
      )
        skipped[path] = `${details?.size}:${details?.mtimeMs}`;
      else kept.push(path);
    }
    if (kept.length > 0) await this.store.add(kept, options);
    return skipped;
  }

  /** Deletes a file, and the folders that are empty then. */
  private async remove(path: string): Promise<boolean> {
    const target = join(this.workspace, path);
    try {
      // Through a link, this would delete a file somewhere else.
      if ((await realpath(dirname(target))) !== dirname(target)) return false;
      await unlink(target);
    } catch {
      return !(await Bun.file(target).exists());
    }
    try {
      for (
        let folder = dirname(target);
        folder !== this.workspace;
        folder = dirname(folder)
      )
        await rmdir(folder);
    } catch {
      // Not empty, so it stays.
    }
    return true;
  }

  /** Old versions are deleted by the time of their tree. */
  private async keep(tree: string): Promise<void> {
    const now = new Date();
    const object = join("objects", tree.slice(0, 2), tree.slice(2));
    // Without an object of its own, it is in a pack, which is never deleted.
    await utimes(join(this.store.folder, object), now, now).catch(
      () => undefined,
    );
  }

  /** Lets the next harness in this folder start where this one is. */
  private async shareIndex(): Promise<void> {
    const draft = `${this.index}-draft`;
    await copyIndex(this.index, draft);
    await rename(draft, join(this.store.folder, "index"));
  }

  /** Once a day: deletes old versions, and those of folders not used any more. */
  private async tidy(): Promise<void> {
    const { folder } = this.store;
    const marker = join(folder, "used");
    if (Date.now() - (await modifiedAt(marker)) < DAY_MS) return;
    await writeFile(marker, "");
    const parent = dirname(folder);
    for (const name of await readdir(parent)) {
      const used = await modifiedAt(join(parent, name, "used"));
      if (used > 0 && Date.now() - used > KEEP_STORES_MS)
        await rm(join(parent, name), { recursive: true, force: true });
    }
    for (const name of await readdir(folder)) {
      if (!name.startsWith("index-")) continue;
      const path = join(folder, name);
      if (Date.now() - (await modifiedAt(path)) > DAY_MS)
        await rm(path, { force: true });
    }
    const expiry = Math.floor((Date.now() - KEEP_VERSIONS_MS) / 1_000);
    await this.store.run(["prune", `--expire=${expiry}`], {
      index: join(folder, "index"),
    });
  }
}

/** The path as the history names it, or undefined if it is not in the workspace. */
export function pathInWorkspace(
  workspace: string,
  path: string,
): string | undefined {
  return isWithin(workspace, path) ? relative(workspace, path) : undefined;
}
