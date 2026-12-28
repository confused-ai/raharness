import { mkdir, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { CommandGate } from "../gate/command-gate";
import { keysForSites } from "../gate/site-keys";
import { gitIdentity } from "../git/identity";
import { spawnSandboxedCommand } from "../sandbox";
import { CapturedOutput, readPipe, shareLimit } from "./command-output";
import { OutputTail } from "./output";

/** How long to wait for output from processes that outlive their command. */
const OUTPUT_GRACE_MS = 1_000;
/** What the user sees of a command that is still running. */
const LATEST_LINES = 3;
const LATEST_INTERVAL_MS = 150;
const DEFAULT_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

/** Of our own environment, commands get only these, and the PATH. */
export const PASSED_ON = ["LANG", "LC_ALL", "TERM", "CI"];

/** Commands get their own home and temp folders, and none of our secrets. */
async function commandEnvironment(
  workspace: string,
  hasInternet: boolean,
): Promise<Record<string, string>> {
  const temp = resolve(workspace, ".harness/tmp");
  const home = resolve(workspace, ".harness/home");
  await mkdir(temp, { recursive: true });
  await mkdir(home, { recursive: true });
  return {
    ...Object.fromEntries(
      PASSED_ON.flatMap((name) => {
        const value = Bun.env[name];
        return value ? [[name, value]] : [];
      }),
    ),
    PATH: Bun.env.PATH ?? DEFAULT_PATH,
    HOME: home,
    TMPDIR: temp,
    TMP: temp,
    TEMP: temp,
    PWD: workspace,
    // Bun loads .env by itself and exits silently when the sandbox hides it.
    BUN_OPTIONS: "--no-env-file",
    // Without internet and without these, npx and npm try again until the time
    // is up, and nobody learns why.
    ...(!hasInternet && { npm_config_fetch_retries: "0", PIP_RETRIES: "0" }),
  };
}

export type ShellOptions = {
  /** Added to the environment, such as { CI: "1" }. */
  env?: Record<string, string>;
  /** Lets it open and reach ports of this computer, which nothing else can. */
  localhost?: boolean;
  /** The only sites that it can reach, with the user's keys for them. */
  sites?: string[];
  /** Folders outside the workspace that it can read, such as those of skills. */
  readable?: string[];
  /** Gets the last lines a few times per second, for the user. */
  onOutput?: (latest: string[]) => void;
};

/** What a command printed since the last time that this was taken. */
export type ShellOutput = { stdout: CapturedOutput; stderr: CapturedOutput };

export type RunningShell = {
  /** Each output is only given once. */
  takeOutput: () => ShellOutput;
  /** Kills the command and what it started. `ended` follows. */
  stop: () => void;
  /** After everything it left running has been stopped, and its output read. */
  ended: Promise<{ exitCode: number; notes: string[] }>;
};

/** Starts a command in the sandbox. Whoever calls this has to stop it. */
export async function startShell(
  command: string,
  { env, localhost = false, sites = [], readable, onOutput }: ShellOptions = {},
): Promise<RunningShell> {
  const workspace = await realpath(process.cwd());
  const ownEnv = await commandEnvironment(workspace, sites.length > 0);
  const identity = await gitIdentity(command);
  const gate =
    sites.length > 0
      ? await CommandGate.open({
          sites,
          keys: keysForSites(sites),
          folder: ownEnv.TMPDIR,
        })
      : undefined;
  const { child, cleanUp } = await spawnSandboxedCommand(
    command,
    workspace,
    { ...gate?.env, ...ownEnv, ...identity, ...env },
    localhost,
    { readable, gatePort: gate?.port },
  ).catch(async (error: unknown) => {
    await gate?.close();
    throw error;
  });
  const stop = (): void => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  };

  const captured = (): ShellOutput => ({
    stdout: new CapturedOutput("stdout"),
    stderr: new CapturedOutput("stderr"),
  });
  let output = captured();
  // Each has its own: mixed, they could cut a secret in two.
  const [stdoutTail, stderrTail] = [new OutputTail(), new OutputTail()];
  let changed: OutputTail | undefined;
  const follow =
    (name: keyof ShellOutput, tail: OutputTail) => (text: string) => {
      output[name].add(text);
      if (!onOutput || !text) return;
      tail.add(text);
      changed = tail;
    };
  const showLatest =
    onOutput &&
    setInterval(() => {
      const latest = changed?.latest(LATEST_LINES) ?? [];
      changed = undefined;
      if (latest.length > 0) onOutput(latest);
    }, LATEST_INTERVAL_MS);

  const { promise: stopped, resolve: stopReading } =
    Promise.withResolvers<void>();
  const reading = Promise.all([
    readPipe(child.stdout, stopped, follow("stdout", stdoutTail)),
    readPipe(child.stderr, stopped, follow("stderr", stderrTail)),
  ]);
  const end = async () => {
    try {
      const exitCode = await child.exited;
      // Stop what the command left running, first its process group. If
      // anything survives, it must not keep us waiting for its output.
      stop();
      const notes = await cleanUp();
      const grace = setTimeout(stopReading, OUTPUT_GRACE_MS);
      await reading.finally(() => clearTimeout(grace));
      return { exitCode, notes: [...notes, ...(gate?.notes() ?? [])] };
    } finally {
      clearInterval(showLatest);
      await gate?.close();
    }
  };
  return {
    takeOutput: () => {
      const taken = output;
      output = captured();
      return taken;
    },
    stop,
    ended: end(),
  };
}

export type ShellResult = ShellOutput & {
  how: "exited" | "timed out" | "stopped";
  exitCode: number;
  /** What the model should know, such as files that were switched off. */
  notes: string[];
};

/** Runs a command in the sandbox until it ends, takes too long or is stopped. */
export async function runShell(
  command: string,
  {
    timeoutMs,
    signal,
    ...options
  }: ShellOptions & { timeoutMs: number; signal?: AbortSignal },
): Promise<ShellResult> {
  const shell = await startShell(command, options);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    shell.stop();
  }, timeoutMs);
  if (signal?.aborted) shell.stop();
  else signal?.addEventListener("abort", shell.stop, { once: true });
  try {
    const { exitCode, notes } = await shell.ended;
    const how = signal?.aborted ? "stopped" : timedOut ? "timed out" : "exited";
    return { how, exitCode, notes, ...shell.takeOutput() };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", shell.stop);
  }
}

/** The output as the model gets it: without secrets, and not too long. */
export async function outputText(
  { stdout, stderr }: ShellOutput,
  maxChars: number,
): Promise<string> {
  const workspace = await realpath(process.cwd());
  const limits = shareLimit(maxChars, stdout.length, stderr.length);
  return [
    `stdout:\n${await stdout.show(limits.stdout, workspace)}`,
    `stderr:\n${await stderr.show(limits.stderr, workspace)}`,
  ].join("\n");
}
