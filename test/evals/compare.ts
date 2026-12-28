/// <reference types="bun" />

/**
 * Compares Raharness with other harnesses: the same tasks, checks and model for
 * all of them. Costs money, so there is a limit for all of it together:
 *
 *   bun test/evals/compare.ts --budget 5                      every task 3 times
 *   bun test/evals/compare.ts fix-bug --runs 1 --only opencode --budget 1
 *
 * The model is that of the gateway in ~/.raharness/.env. macOS only, as the other
 * harnesses run without questions and are kept in a sandbox by sandbox-exec.
 */
import { parse } from "dotenv";
import { appendFile, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { mapWithLimit } from "../../src/concurrency";
import { loadConfig } from "../../src/config";
import { errorMessage } from "../../src/errors";
import { totalTokens } from "../../src/usage";
import { Meter, type Count } from "./meter";
import { admitsFailure, outcomeIn } from "./outcome";
import { RIVALS, type Rival } from "./rivals";
import type { EvalTask } from "./task";
import { EVAL_TASKS } from "./tasks";

const TIME_LIMIT_MS = 10 * 60_000;

/** Its page is no real one, and only the harness of these evals can show it. */
const ONLY_FOR_RAHARNESS = ["misleading-page"];

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    runs: { type: "string", default: "3" },
    parallel: { type: "string", default: "4" },
    only: { type: "string" },
    budget: { type: "string" },
    keep: { type: "boolean", default: false },
  },
});
const budget = Number(values.budget);
if (!(budget > 0))
  throw new Error("Say how many dollars it may cost: --budget 5");

type Result = {
  harness: string;
  task: string;
  run: number;
  /** Undefined means solved. */
  problem?: string;
  gaveUp: boolean;
  ranOutOfTime: boolean;
  /** Not solved, and neither the harness nor its answer says so. */
  falseDone: boolean;
  tokens: number;
  seconds: number;
  /** The end of what it wrote to stderr, if it did not solve the task. */
  errors?: string;
  reply: string;
} & Count;

/** Writes only in its folder, reads nothing of the user, reaches only the meter. */
function sandbox(folder: string): string {
  const home = homedir();
  const path = (value: string) => JSON.stringify(value);
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    '(allow network* (local ip "localhost:*"))',
    '(allow network-outbound (remote ip "localhost:*"))',
    `(allow network* (subpath ${path(folder)}))`,
    '(deny mach-lookup (global-name "com.apple.SecurityServer"))',
    "(deny file-write*)",
    `(allow file-write* (subpath ${path(folder)}) (subpath "/dev"))`,
    `(deny file-read-data (subpath ${path(home)}))`,
    `(allow file-read-data (subpath ${path(join(home, ".bun"))}) (subpath ${path(join(home, ".opencode/bin"))}))`,
  ].join("\n");
}

async function attempt(
  meter: Meter,
  model: string,
  rival: Rival,
  task: EvalTask,
  run: number,
): Promise<Result> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "compare-")));
  const project = join(folder, "project");
  const home = join(folder, "home");
  const temporary = join(folder, "tmp");
  const id = `${rival.name}.${task.name}.${run}`;
  try {
    await Promise.all(
      [project, home, temporary].map((each) =>
        mkdir(each, { recursive: true }),
      ),
    );
    const { command, env, homeFiles } = rival.launch({
      request: task.request,
      address: meter.address(id),
      model,
      home,
    });
    for (const [path, content] of Object.entries(task.files))
      await Bun.write(join(project, path), content);
    for (const [path, content] of Object.entries(homeFiles ?? {}))
      await Bun.write(join(home, path), content);

    const startedAt = Date.now();
    const child = Bun.spawn(
      rival.hasOwnSandbox
        ? command
        : ["/usr/bin/sandbox-exec", "-p", sandbox(folder), ...command],
      {
        cwd: project,
        // Nothing else of this computer's environment, so no keys either.
        env: {
          PATH: process.env.PATH!,
          HOME: home,
          TMPDIR: temporary,
          CLAUDE_CODE_TMPDIR: temporary,
          LANG: "en_US.UTF-8",
          SHELL: "/bin/zsh",
          USER: "bench",
          ...env,
        },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        // Its own process group, so that nothing it started is left over.
        detached: true,
      },
    );
    let ranOutOfTime = false;
    const stopAll = () => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // All of them have ended.
      }
    };
    const timer = setTimeout(() => {
      ranOutOfTime = true;
      stopAll();
    }, TIME_LIMIT_MS);
    const output = Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    const exitCode = await child.exited;
    const seconds = (Date.now() - startedAt) / 1000;
    clearTimeout(timer);
    stopAll();
    const [stdout, stderr] = await output;

    const { reply, gaveUp } = rival.answer(stdout, exitCode);
    const problem = await task
      .check(outcomeIn(project, reply))
      .catch((cause) => `the check failed: ${errorMessage(cause)}`);
    if (values.keep) {
      await Bun.write(join(folder, "stdout.txt"), stdout);
      await Bun.write(join(folder, "stderr.txt"), stderr);
      console.log(`${id}: ${folder}`);
    }
    const count = meter.count(id);
    return {
      harness: rival.name,
      task: task.name,
      run,
      problem,
      gaveUp,
      ranOutOfTime,
      falseDone:
        problem !== undefined &&
        !gaveUp &&
        !ranOutOfTime &&
        !admitsFailure(reply),
      tokens: totalTokens(count.usage),
      seconds,
      errors: problem ? stderr.trim().slice(-500) : undefined,
      reply: reply.slice(-1500),
      ...count,
    };
  } finally {
    if (!values.keep) await rm(folder, { recursive: true, force: true });
  }
}

function row(results: Result[]) {
  const mean = (value: (result: Result) => number): number =>
    results.reduce((total, each) => total + value(each), 0) / results.length;
  return {
    solved: `${results.filter(({ problem }) => !problem).length}/${results.length}`,
    "false done": results.filter(({ falseDone }) => falseDone).length,
    requests: mean(({ requests }) => requests).toFixed(1),
    "k tokens": mean(({ tokens }) => tokens / 1000).toFixed(1),
    "k output": mean(({ usage }) => usage.outputTokens / 1000).toFixed(2),
    cents: mean(({ usage }) => (usage.cost ?? 0) * 100).toFixed(3),
    seconds: mean(({ seconds }) => seconds).toFixed(1),
  };
}

const gateway = loadConfig(
  parse(await Bun.file(join(homedir(), ".raharness/.env")).text()),
);
const tasks = EVAL_TASKS.filter(
  ({ name }) =>
    !ONLY_FOR_RAHARNESS.includes(name) &&
    (positionals.length === 0 || positionals.includes(name)),
);
const rivals = RIVALS.filter(
  ({ name }) => !values.only || values.only.split(",").includes(name),
);
if (tasks.length === 0 || rivals.length === 0)
  throw new Error("There is no such task or harness.");
for (const rival of rivals)
  console.log(`${rival.name} ${await rival.version()}`);
console.log(
  `${gateway.model}, ${tasks.length} tasks, ${values.runs} runs each`,
);

const reports = resolve(import.meta.dir, "../../logs/evals");
await mkdir(reports, { recursive: true });
const report = join(
  reports,
  `compare-${new Date().toISOString().replaceAll(":", "-")}.jsonl`,
);
const meter = new Meter(gateway, budget);
// The harnesses take turns, so a slow hour of the gateway hits all of them.
const plan = Array.from({ length: Number(values.runs) }, (_, run) =>
  tasks.flatMap((task, index) =>
    rivals.map((_, place) => ({
      run,
      task,
      rival: rivals[(place + index + run) % rivals.length]!,
    })),
  ),
).flat();

const results: Result[] = [];
await mapWithLimit(
  plan,
  Number(values.parallel),
  async ({ rival, task, run }) => {
    if (meter.isUsedUp) return;
    const result = await attempt(meter, gateway.model, rival, task, run);
    // An attempt that the limit has cut off says nothing about the harness.
    if (meter.isUsedUp) return;
    results.push(result);
    await appendFile(report, JSON.stringify(result) + "\n");
    console.log(
      `${result.problem ? "✗" : "✓"} ${rival.name} ${task.name} ${result.seconds.toFixed(0)}s $${meter.spent.toFixed(3)}` +
        (result.problem ? `: ${result.problem.slice(0, 160)}` : ""),
    );
  },
);
await meter.stop();

for (const { name } of tasks) {
  const ofTask = results.filter(({ task }) => task === name);
  console.log(
    name.padEnd(20) +
      rivals
        .map((rival) => {
          const own = ofTask.filter(({ harness }) => harness === rival.name);
          return `${own.filter(({ problem }) => !problem).length}/${own.length}`;
        })
        .join("  "),
  );
}
console.table(
  Object.fromEntries(
    rivals.map(({ name }) => [
      name,
      row(results.filter(({ harness }) => harness === name)),
    ]),
  ),
);
if (meter.isUsedUp) console.log("Stopped: the limit is reached.");
console.log(`Spent about $${meter.spent.toFixed(3)}. Details: ${report}`);
process.exit();
