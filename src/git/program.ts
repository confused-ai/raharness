import { realpath } from "node:fs/promises";
import { findProgram, outsidePath } from "../outside-programs";

const MAX_OUTPUT_CHARS = 400_000;
const TIMEOUT_MS = 20_000;

/** What git and gh need to find the user's settings and to sign in. */
const PASSED_ON = [
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "SSH_AUTH_SOCK",
  "XDG_CONFIG_HOME",
  "GH_CONFIG_DIR",
  "GH_HOST",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  ...["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"].flatMap((name) => [
    name,
    name.toLowerCase(),
  ]),
];

type Options = {
  /** Default: the workspace. */
  cwd?: string;
  /** Text for its standard input. */
  input?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
};

type Result = { exitCode: number; stdout: string; stderr: string };

/**
 * Runs a program of the user outside the sandbox, with the network and the
 * user's own settings. Only for fixed programs whose arguments were checked:
 * never for anything that an agent can choose freely.
 */
export async function runOutside(
  program: "git" | "gh",
  args: string[],
  { cwd, input, signal, timeoutMs = TIMEOUT_MS }: Options = {},
): Promise<Result> {
  const workspace = await realpath(process.cwd());
  const file = findProgram(program, workspace);
  if (!file) throw new Error(`${program} is not installed.`);
  signal?.throwIfAborted();
  const child = Bun.spawn([file, ...args], {
    cwd: cwd ?? workspace,
    env: {
      ...Object.fromEntries(
        PASSED_ON.flatMap((name) => {
          const value = Bun.env[name];
          return value ? [[name, value]] : [];
        }),
      ),
      PATH: outsidePath(workspace),
      // Nobody can answer: the terminal belongs to the harness.
      GIT_TERMINAL_PROMPT: "0",
      GH_PROMPT_DISABLED: "1",
      GH_NO_UPDATE_NOTIFIER: "1",
      NO_COLOR: "1",
    },
    stdin: input === undefined ? "ignore" : new Blob([input]),
    stdout: "pipe",
    stderr: "pipe",
    // Out of reach of Ctrl-C, and stopped together with what it started.
    detached: true,
  });
  let timedOut = false;
  const stop = (): void => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  };
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, timeoutMs);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    signal?.throwIfAborted();
    if (timedOut)
      throw new Error(`${program} did not finish within ${timeoutMs} ms.`);
    return {
      exitCode,
      stdout: stdout.slice(0, MAX_OUTPUT_CHARS),
      stderr: stderr.slice(0, MAX_OUTPUT_CHARS),
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

/** So that nothing in the repository can make git start another program. */
const HARMLESS = [
  "--no-pager",
  ...[
    "core.hooksPath=/dev/null",
    "core.fsmonitor=false",
    "log.showSignature=false",
    "safe.bareRepository=explicit",
    // The address of such a remote is a command.
    "protocol.ext.allow=never",
  ].flatMap((setting) => ["-c", setting]),
];

/** Runs git in the workspace, outside the sandbox. */
export const runGit = (args: string[], options?: Options): Promise<Result> =>
  runOutside("git", [...HARMLESS, ...args], options);

/** What git prints, or undefined if it fails. */
export async function askGit(
  args: string[],
  options?: Options,
): Promise<string | undefined> {
  const { exitCode, stdout } = await runGit(args, options);
  return exitCode === 0 ? stdout.trim() : undefined;
}
