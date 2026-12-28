import { printable } from "../printable";
import { startShell, type RunningShell, type ShellOptions } from "./shell";

const MAX_RUNNING = 8;
/** A command that cannot start says so within this time. */
const FIRST_LOOK_MS = 1_500;
/** For stopping everything when the harness ends. */
const STOP_MS = 2_000;
const MAX_NAME_CHARS = 120;

export type BackgroundCommand = {
  id: number;
  command: string;
  shell: RunningShell;
  startedAt: number;
  /** Undefined while it runs. */
  exitCode?: number;
};

const wait = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    if (signal?.aborted) done();
    else signal?.addEventListener("abort", done, { once: true });
  });

/**
 * Commands that go on while the agent does other things, such as a server.
 * They belong to the harness: when it ends, they are stopped.
 */
export class BackgroundCommands {
  private readonly commands = new Map<number, BackgroundCommand>();
  private lastId = 0;

  async start(
    command: string,
    options: ShellOptions,
    signal?: AbortSignal,
  ): Promise<BackgroundCommand> {
    const running = this.list().filter(isRunning);
    if (running.length >= MAX_RUNNING)
      throw new Error(
        `${MAX_RUNNING} commands run in the background already: ${running.map(({ id }) => id).join(", ")}. Stop one with check_command first.`,
      );
    const shell = await startShell(command, options);
    const started: BackgroundCommand = {
      id: ++this.lastId,
      command,
      shell,
      startedAt: Date.now(),
    };
    this.commands.set(started.id, started);
    // A failure to clean up is an end too, and must not go unhandled.
    void shell.ended.then(
      ({ exitCode }) => (started.exitCode = exitCode),
      () => (started.exitCode = -1),
    );
    await this.waitForEnd(started, FIRST_LOOK_MS, signal);
    if (signal?.aborted) {
      await this.stop(started);
      this.forget(started);
      signal.throwIfAborted();
    }
    return started;
  }

  get(id: number): BackgroundCommand {
    const found = this.commands.get(id);
    if (found) return found;
    const ids = [...this.commands.keys()].join(", ");
    throw new Error(
      `There is no background command ${id}. ${ids ? `There are: ${ids}.` : "None was started, or all have ended and their output was read."}`,
    );
  }

  list(): BackgroundCommand[] {
    return [...this.commands.values()];
  }

  /** Returns as soon as it ends, or after this time. */
  async waitForEnd(
    { shell }: BackgroundCommand,
    ms: number,
    signal?: AbortSignal,
  ): Promise<void> {
    const ended = shell.ended.then(
      () => undefined,
      () => undefined,
    );
    const timeOver = new AbortController();
    const signals = signal ? [signal, timeOver.signal] : [timeOver.signal];
    await Promise.race([ended, wait(ms, AbortSignal.any(signals))]);
    // Ends the timer, which would keep the program open.
    timeOver.abort();
  }

  async stop(command: BackgroundCommand): Promise<void> {
    if (!isRunning(command)) return;
    command.shell.stop();
    await command.shell.ended.catch(() => undefined);
  }

  /** After its end was reported. */
  forget({ id }: BackgroundCommand): void {
    this.commands.delete(id);
  }

  /** When the harness ends. Kills at once, then cleans up for a short time. */
  async stopAll(): Promise<void> {
    const running = this.list().filter(isRunning);
    this.commands.clear();
    this.killAll(running);
    if (running.length === 0) return;
    const ended = running.map(({ shell }) =>
      shell.ended.catch(() => undefined),
    );
    await Promise.race([Promise.all(ended), Bun.sleep(STOP_MS)]);
  }

  /** Also works while the process exits, when nothing can be awaited. */
  killAll(running = this.list().filter(isRunning)): void {
    for (const { shell } of running) shell.stop();
  }
}

export const isRunning = ({ exitCode }: BackgroundCommand): boolean =>
  exitCode === undefined;

/** Such as "3 min". */
export function runningTime({ startedAt }: BackgroundCommand): string {
  const minutes = Math.floor((Date.now() - startedAt) / 60_000);
  return minutes > 0 ? `${minutes} min` : "less than a minute";
}

/** Such as "2: `bun run dev` (running for 3 min)". */
export function describeCommand(command: BackgroundCommand): string {
  const { id, exitCode } = command;
  const state = isRunning(command)
    ? `running for ${runningTime(command)}`
    : `ended with exit code ${exitCode}`;
  return `${id}: \`${printable(command.command, MAX_NAME_CHARS)}\` (${state})`;
}

/** There is one harness in each process, and these commands belong to it. */
export const background = new BackgroundCommands();
