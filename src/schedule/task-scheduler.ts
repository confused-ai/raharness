import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import { errorMessage } from "../errors";
import { isWithin } from "../paths";
import { containsSecret } from "../secrets";
import { Arrivals } from "./arrivals";
import {
  isRunning,
  nameFor,
  type Permission,
  type Run,
  type Schedule,
  type Schedules,
} from "./schedules";
import type { Start, SystemScheduler } from "./system-scheduler";
import { lastTime, type When } from "./when";

const MAX_TASK_CHARS = 4_000;
const MAX_TASKS = 50;
/** Until then a run may still be about to start, such as after the computer wakes up. */
const LATE_MS = 5 * 60_000;
const MAX_LOG_CHARS = 500;

export const NOT_HERE =
  "Scheduled tasks need macOS, or Linux with systemd. While Raharness is open, /loop sends a message again and again.";

/** Whether a task should run now. The system also starts it at every login. */
export function isDue(
  { when, created, requested = 0 }: Schedule,
  run: Run | undefined,
  now = Date.now(),
): boolean {
  const wanted = Math.max(lastTime(when, now) ?? 0, requested);
  return wanted > Math.max(run?.started ?? 0, requested ? 0 : created);
}

/** The files that a task waits for. Undefined if it waits for a time. */
export const arrivalsFor = (
  { name, when, folder }: Pick<Schedule, "name" | "when" | "folder">,
  schedules: Schedules,
): Arrivals | undefined =>
  when.kind === "files"
    ? new Arrivals(schedules, name, resolve(folder, when.folder))
    : undefined;

type Options = {
  schedules: Schedules;
  /** Not set where the system cannot start tasks. */
  system: SystemScheduler | undefined;
  /** How the system starts the task with this name. */
  startFor: (name: string) => Omit<Start, "log" | "folder">;
  /** Where the user is. A task runs in the folder in which it was made. */
  folder: string;
  /** Why a run would not work, although this session does. */
  settingsProblem: () => string | undefined;
};

/** Makes tasks run by themselves, also when the harness is closed. */
export class TaskScheduler {
  readonly schedules: Schedules;

  constructor(private readonly options: Options) {
    this.schedules = options.schedules;
  }

  get isPossible(): boolean {
    return this.options.system !== undefined;
  }

  /** Throws if this cannot be scheduled. */
  check(task: string): void {
    if (!this.isPossible) throw new Error(NOT_HERE);
    if (!task) throw new Error("Say what to do, after the time.");
    if (task.length > MAX_TASK_CHARS)
      throw new Error(
        `A task can have up to ${MAX_TASK_CHARS} characters; this one has ${task.length}.`,
      );
    if (containsSecret(task))
      throw new Error(
        "This looks like it has a secret in it. It is not saved.",
      );
    if (this.schedules.list().schedules.length >= MAX_TASKS)
      throw new Error(`There can be up to ${MAX_TASKS} scheduled tasks.`);
    const problem = this.options.settingsProblem();
    if (problem) throw new Error(problem);
  }

  /**
   * The same with a folder that is there, as seen from this one. Throws if the
   * task could not read what is in it.
   */
  prepare(when: When): When {
    if (when.kind !== "files") return when;
    const root = realpathSync(this.options.folder);
    const named = when.folder.replace(/^~(?=\/|$)/, homedir());
    let folder: string;
    try {
      folder = realpathSync(resolve(root, named));
      // Throws if it is a file.
      realpathSync(join(folder, "."));
    } catch {
      throw new Error(`There is no folder ${when.folder} in this folder.`);
    }
    if (!isWithin(root, folder))
      throw new Error(
        `A task only works in the folder in which it was made. Start Raharness in ${when.folder} and schedule it there.`,
      );
    return { kind: "files", folder: relative(root, folder) || "." };
  }

  async add(time: When, task: string): Promise<Schedule> {
    this.check(task);
    const when = this.prepare(time);
    const { startFor, folder } = this.options;
    const taken = [
      ...this.schedules.taskNames(),
      ...this.schedules.runs().map(({ name }) => name),
    ];
    const name = nameFor(task, taken);
    const schedule = {
      name,
      when,
      task,
      folder,
      created: Date.now(),
      allowed: [],
    };
    // First, as the system may start it at once.
    this.schedules.save(schedule);
    try {
      arrivalsFor(schedule, this.schedules)?.skipAll();
      const log = this.schedules.logFile(name);
      await this.system.add(name, when, { ...startFor(name), folder, log });
    } catch (error) {
      this.schedules.remove(name);
      throw error;
    }
    return schedule;
  }

  /** Also stops it if it runs now. */
  async remove(name: string): Promise<void> {
    await this.system.remove(name);
    this.schedules.remove(name);
    this.schedules.removeRun(name);
    this.schedules.removeLog(name);
  }

  async runNow(name: string): Promise<void> {
    const schedule = this.find(name);
    const run = this.schedules.lastRun(name);
    if (run && isRunning(run)) throw new Error(`${name} is running now.`);
    this.schedules.save({ ...schedule, requested: Date.now() });
    try {
      await this.system.startNow(name);
    } catch (error) {
      this.schedules.save(schedule);
      throw error;
    }
  }

  /** What its last run wanted to do, but may not. */
  refused(name: string): Permission[] {
    const { allowed } = this.find(name);
    return (this.schedules.lastRun(name)?.refused ?? []).flatMap(
      ({ key, label }) =>
        key && !allowed.some((each) => each.key === key)
          ? [{ key, label }]
          : [],
    );
  }

  allow(name: string, permissions: Permission[]): void {
    const schedule = this.find(name);
    this.schedules.save({
      ...schedule,
      allowed: [...schedule.allowed, ...permissions],
    });
  }

  find(name: string): Schedule {
    const schedule = this.schedules.get(name);
    if (!schedule)
      throw new Error(`There is no scheduled task named '${name}'.`);
    return schedule;
  }

  /** Says so if the system did not start a task when it should have. */
  missed(schedule: Schedule, now = Date.now()): string | undefined {
    const run = this.schedules.lastRun(schedule.name);
    if ((run && isRunning(run)) || !isDue(schedule, run, now - LATE_MS))
      return undefined;
    const log = this.log(schedule.name);
    return `It did not start when it should have.${log ? ` ${log}` : ""}`;
  }

  private log(name: string): string {
    try {
      const file = this.schedules.logFile(name);
      return readFileSync(file, "utf8").trim().slice(-MAX_LOG_CHARS);
    } catch {
      return "";
    }
  }

  private get system(): SystemScheduler {
    const { system } = this.options;
    if (!system) throw new Error(NOT_HERE);
    return system;
  }
}

/** For the result of a run that could not even begin. */
export const failedRun = (
  { name, task }: Pick<Schedule, "name" | "task">,
  started: number,
  error: unknown,
): Run => ({
  name,
  task,
  started,
  pid: process.pid,
  ended: Date.now(),
  ok: false,
  said: errorMessage(error),
  problems: [],
  refused: [],
  isSeen: false,
  isQuiet: false,
});
