import { realpath } from "node:fs/promises";
import { errorMessage } from "../errors";
import {
  pathInWorkspace,
  type FileChange,
  type FileHistory,
  type Snapshot,
} from "../storage/file-history";
import type { ToolEffect } from "../tools/tool";
import { resolveWritePath } from "../tools/workspace-paths";

/**
 * What the files of the workspace were before the work on one message, so that
 * it can be checked and undone. Shared by all agents that work on the message.
 */
export class TurnFiles {
  /** Files that tools changed. They count even if the project ignores them. */
  private readonly written = new Set<string>();
  /** Undefined until something changes files. */
  private first: Promise<Snapshot | undefined> | undefined;
  private reported: Snapshot | undefined;
  /** Why there are no versions of the files, if that was tried. */
  problem: string | undefined;

  constructor(
    private readonly openHistory: () => Promise<FileHistory>,
    /** Gets the version before the first change, also when it grows. */
    private readonly onBefore?: (before: Snapshot) => void,
  ) {}

  /**
   * To be called before a tool runs. Never fails: without versions of the files
   * the work goes on, and `problem` says why there are none.
   */
  async beforeTool(effect: ToolEffect): Promise<void> {
    if (effect.kind !== "write-file" && effect.kind !== "run-command") return;
    this.first ??= this.record((history) => history.snapshot());
    const path =
      effect.kind === "write-file"
        ? await fileInWorkspace(effect.path)
        : undefined;
    if (path !== undefined && !this.written.has(path)) {
      this.written.add(path);
      const earlier = this.first;
      this.first = this.record(async (history) => {
        const before = await earlier;
        // Without this, undoing would delete a file that was there before.
        return before && (await history.isIgnored(path))
          ? history.addTo(before, [path])
          : before;
      });
    }
    await this.first;
  }

  /** The version before the first change, or undefined if there is none. */
  async before(): Promise<Snapshot | undefined> {
    return this.first;
  }

  /** The version of now, if there is one from before to compare it with. */
  async now(): Promise<Snapshot | undefined> {
    if (!(await this.first)) return undefined;
    return this.attempt((history) => history.snapshot(this.written));
  }

  /** What differs between two versions, also of files that are not kept. */
  async changes(from: Snapshot, to: Snapshot): Promise<FileChange[]> {
    const history = await this.openHistory();
    const skipped = Object.keys({ ...from.skipped, ...to.skipped })
      .filter((path) => from.skipped[path] !== to.skipped[path])
      .map((path): FileChange => ({ path, kind: "changed" }));
    return [...(await history.changes(from.tree, to.tree)), ...skipped];
  }

  /** What was in a text file before the work. */
  async textBefore(path: string): Promise<string | undefined> {
    const before = await this.first;
    return before && (await this.openHistory()).read(before.tree, path);
  }

  /** What became of the files that are gone, see `FileHistory`. */
  async gone(from: Snapshot, to: Snapshot) {
    return (await this.openHistory()).gone(from.tree, to.tree);
  }

  private async record(
    action: (history: FileHistory) => Promise<Snapshot | undefined>,
  ): Promise<Snapshot | undefined> {
    const before = await this.attempt(action);
    if (before && before !== this.reported) this.onBefore?.(before);
    this.reported = before;
    return before;
  }

  private async attempt<T>(
    action: (history: FileHistory) => Promise<T>,
  ): Promise<T | undefined> {
    if (this.problem !== undefined) return undefined;
    try {
      return await action(await this.openHistory());
    } catch (error) {
      this.problem ??= errorMessage(error);
      return undefined;
    }
  }
}

/** Undefined for a path that the tool will refuse anyway. */
async function fileInWorkspace(path: string): Promise<string | undefined> {
  try {
    const workspace = await realpath(process.cwd());
    return pathInWorkspace(workspace, await resolveWritePath(path));
  } catch {
    return undefined;
  }
}
