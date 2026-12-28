import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Schedules } from "./schedules";

const HOUR_MS = 60 * 60_000;
/** So a task that makes new files in a way that is not noticed cannot go on forever. */
const MAX_STARTS_PER_HOUR = 20;
const POLL_MS = 1_000;
/** A download that takes longer starts the task when its last change comes. */
const MAX_WAIT_MS = 10 * 60_000;

/** What programs write to until a file is complete, and what is hidden. */
const UNFINISHED = /^(?:\.|~\$)|\.(?:part|partial|crdownload|download|tmp)$/i;

/** Tools that can make files. Those of servers and plugins are named server__tool. */
const canMakeFiles = (tool: string): boolean =>
  [
    "run_command",
    "write_file",
    "create_document",
    "create_media",
    "delegate",
  ].includes(tool) || tool.includes("__");

/** The complete files right in a folder. Throws if it cannot be read. */
export const filesIn = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !UNFINISHED.test(entry.name))
    .map(({ name }) => name)
    .sort();

/**
 * Knows which files in a folder are new for a task. A file is new if there was
 * none with its name. What the task itself makes is not new, as it would start
 * itself again and again.
 */
export class Arrivals {
  /** Calls that go on now, and the files from before the first of them. */
  private readonly making = new Set<string>();
  private before = new Set<string>();

  constructor(
    private readonly schedules: Schedules,
    private readonly task: string,
    readonly folder: string,
  ) {}

  /** Everything that is there now is not new any more. */
  skipAll(): void {
    this.save(filesIn(this.folder));
  }

  /** The new files. One that is gone is forgotten: it is new if it comes back. */
  find(): string[] {
    const files = filesIn(this.folder);
    const { files: known } = this.schedules.seen(this.task);
    const seen = new Set(known);
    const kept = files.filter((name) => seen.has(name));
    if (kept.length < known.length) this.save(kept);
    return files.filter((name) => !seen.has(name));
  }

  /** Counts a start, and says whether there were too many. */
  mayStart(now = Date.now()): boolean {
    const { files, starts } = this.schedules.seen(this.task);
    const recent = starts.filter((time) => now - time < HOUR_MS);
    if (recent.length >= MAX_STARTS_PER_HOUR) return false;
    this.schedules.saveSeen(this.task, { files, starts: [...recent, now] });
    return true;
  }

  /** These are taken care of. */
  add(names: string[]): void {
    if (names.length > 0)
      this.save([...this.schedules.seen(this.task).files, ...names]);
  }

  toolStarted({ id, name }: { id: string; name: string }): void {
    if (!canMakeFiles(name)) return;
    if (this.making.size === 0) this.before = new Set(this.filesNow());
    this.making.add(id);
  }

  toolEnded({ id }: { id: string }): void {
    if (this.making.delete(id) && this.making.size === 0) this.addMade();
  }

  /** Call this when the task is done: a call that was stopped has no end. */
  close(): void {
    if (this.making.size > 0) this.addMade();
    this.making.clear();
  }

  private addMade(): void {
    this.add(this.filesNow().filter((name) => !this.before.has(name)));
  }

  private filesNow(): string[] {
    try {
      return filesIn(this.folder);
    } catch {
      return [];
    }
  }

  private save(files: string[]): void {
    const { starts } = this.schedules.seen(this.task);
    this.schedules.saveSeen(this.task, { files: [...new Set(files)], starts });
  }
}

function stateOf(path: string): string | undefined {
  try {
    const { size, mtimeMs } = statSync(path);
    return `${size} ${mtimeMs}`;
  } catch {
    return undefined;
  }
}

/** Waits until nobody writes to the files any more. Returns those that are still there. */
export async function settled(
  folder: string,
  names: string[],
  pollMs = POLL_MS,
): Promise<string[]> {
  if (names.length === 0) return [];
  const look = () => names.map((name) => stateOf(join(folder, name)));
  const end = Date.now() + MAX_WAIT_MS;
  let before = look();
  for (let quiet = 0; quiet < 2 && Date.now() < end;) {
    await Bun.sleep(pollMs);
    const now = look();
    quiet = now.every((state, index) => state === before[index])
      ? quiet + 1
      : 0;
    before = now;
  }
  return names.filter((_, index) => before[index] !== undefined);
}

/** The file that came last, to try a task with. */
export function newestFile(folder: string): string[] {
  const [newest] = filesIn(folder)
    .map((name) => ({ name, time: statSync(join(folder, name)).ctimeMs }))
    .sort((a, b) => b.time - a.time);
  return newest ? [newest.name] : [];
}
