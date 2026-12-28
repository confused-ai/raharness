import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { errorCode, errorMessage } from "../errors";
import { writeEntries } from "../storage/json-file";
import { whenSchema } from "./when";

const MAX_NAME_CHARS = 40;
const NAME_WORDS = 4;

/** Something that a task may do without asking; see `approvalScope`. */
const permission = z.object({ key: z.string(), label: z.string() });
export type Permission = z.output<typeof permission>;

const scheduleSchema = z.object({
  when: whenSchema,
  task: z.string().min(1),
  folder: z.string().min(1),
  created: z.number(),
  /** When the user last wanted it to run at once. */
  requested: z.number().optional(),
  allowed: permission.array().default([]),
});
export type Schedule = z.output<typeof scheduleSchema> & { name: string };

/** Something that was said in an earlier run. */
const earlier = z.object({ at: z.number(), text: z.string() });
export type Earlier = z.output<typeof earlier>;

const runSchema = z.object({
  task: z.string(),
  started: z.number(),
  /** Of the program that does it. */
  pid: z.number(),
  ended: z.number().optional(),
  ok: z.boolean().default(false),
  /** The answer, or why there is none. */
  said: z.string().default(""),
  problems: z.string().array().default([]),
  /** What would have needed the user. Without a key it can never be allowed. */
  refused: permission.partial({ key: true }).array().default([]),
  /** The new files that it was for, if it waits for files. */
  files: z.string().array().optional(),
  /** What /resume takes. */
  conversation: z.string().optional(),
  /** The user has been told about it. */
  isSeen: z.boolean().default(false),
  /** There was nothing new, so the user was not told. `said` is empty then. */
  isQuiet: z.boolean().default(false),
  /** The last answer that the user was told, if this run has none. */
  told: earlier.optional(),
  /** What the last quiet run wanted the next one to know. */
  noted: earlier.optional(),
});
/** The last run of a task. */
export type Run = z.output<typeof runSchema> & { name: string };

const seenSchema = z.object({
  files: z.string().array(),
  starts: z.number().array(),
});
/** For a task that waits for files: which are not new, and when it started lately. */
export type Seen = z.output<typeof seenSchema>;

export const isScheduleName = (name: string): boolean =>
  /^[a-z0-9][a-z0-9-]{0,59}$/.test(name);

/** Its first words, as the name is in file names and in what the user types. */
export function nameFor(task: string, taken: string[]): string {
  const words = task
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\p{M}'’]/gu, "")
    .match(/[a-z0-9]+/g);
  const name =
    words
      ?.slice(0, NAME_WORDS)
      .join("-")
      .slice(0, MAX_NAME_CHARS)
      .replace(/-$/, "") || "task";
  if (!taken.includes(name)) return name;
  let number = 2;
  while (taken.includes(`${name}-${number}`)) number++;
  return `${name}-${number}`;
}

/** Whether it still goes on. After a crash, or when the computer went off, it does not. */
export function isRunning({ ended, pid }: Run): boolean {
  if (ended !== undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

/**
 * The tasks that run by themselves, and how each one's last run went. These are
 * separate files, as the runs are other programs than the one the user types in.
 */
export class Schedules {
  constructor(private readonly folder: string) {}

  /** `problems` names files that cannot be read. */
  list(): { schedules: Schedule[]; problems: string[] } {
    const problems: string[] = [];
    const schedules = this.taskNames().flatMap((name) => {
      try {
        return this.get(name) ?? [];
      } catch (error) {
        problems.push(
          `Could not read ${this.taskFile(name)}: ${errorMessage(error)}`,
        );
        return [];
      }
    });
    return { schedules, problems };
  }

  /** Also of tasks whose file is damaged, as the system still starts them. */
  taskNames(): string[] {
    return this.names(".task.json");
  }

  /** Also of tasks that ran once and are gone. */
  runs(): Run[] {
    return this.names(".run.json").flatMap((name) => this.lastRun(name) ?? []);
  }

  /** Undefined if there is none. Throws if it is damaged. */
  get(name: string): Schedule | undefined {
    const saved = this.read(this.taskFile(name));
    return saved === undefined
      ? undefined
      : { ...scheduleSchema.parse(saved), name };
  }

  /** What cannot be read counts as no run. */
  lastRun(name: string): Run | undefined {
    try {
      const { data } = runSchema.safeParse(this.read(this.runFile(name)));
      return data && { ...data, name };
    } catch {
      return undefined;
    }
  }

  /** What cannot be read counts as a folder of which nothing is known. */
  seen(name: string): Seen {
    try {
      const { data } = seenSchema.safeParse(this.read(this.seenFile(name)));
      if (data) return data;
    } catch {
      // Damaged.
    }
    return { files: [], starts: [] };
  }

  saveSeen(name: string, seen: Seen): void {
    this.write(this.seenFile(name), seen);
  }

  save({ name, ...schedule }: Schedule): void {
    this.write(this.taskFile(name), schedule);
  }

  saveRun({ name, ...run }: Run): void {
    this.write(this.runFile(name), run);
  }

  remove(name: string): void {
    rmSync(this.taskFile(name), { force: true });
    rmSync(this.seenFile(name), { force: true });
  }

  removeRun(name: string): void {
    rmSync(this.runFile(name), { force: true });
  }

  /** What the program of a run says when it cannot even start. */
  logFile(name: string): string {
    return join(this.folder, `${name}.log`);
  }

  removeLog(name: string): void {
    rmSync(this.logFile(name), { force: true });
  }

  private taskFile = (name: string) => join(this.folder, `${name}.task.json`);
  private seenFile = (name: string) => join(this.folder, `${name}.seen.json`);
  private runFile = (name: string) => join(this.folder, `${name}.run.json`);

  private names(ending: string): string[] {
    try {
      return readdirSync(this.folder)
        .filter((file) => file.endsWith(ending))
        .map((file) => file.slice(0, -ending.length))
        .filter(isScheduleName)
        .sort();
    } catch {
      return [];
    }
  }

  private read(file: string): unknown {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      if (errorCode(error) === "ENOENT") return undefined;
      throw error;
    }
  }

  private write(file: string, value: Record<string, unknown>): void {
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    writeEntries(file, value, 0o600);
  }
}
