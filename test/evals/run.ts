/// <reference types="bun" />

/**
 * Measures how well a model works in this harness. Costs money and time, so it
 * runs on demand and not with `bun test`:
 *
 *   bun run evals                                  every task 3 times
 *   bun run evals fix-bug impossible --runs 5      only these tasks
 *   bun run evals --model ollama:qwen3:8b --parallel 1
 *
 * All settings of the harness apply, for example MAX_TOKENS=2000 in front.
 * With CHECK_TIMEOUT_MS=0 the harness does not check the work: the difference
 * shows what the checks are worth.
 */
import "dotenv/config";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { mapWithLimit } from "../../src/concurrency";
import { loadConfig } from "../../src/config";
import type { Attempt } from "./attempt";
import type { EvalTask } from "./task";
import { EVAL_TASKS } from "./tasks";

/** Enough for a slow local model. A model that hangs must not stop the others. */
const ATTEMPT_TIMEOUT_MS = 20 * 60_000;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    runs: { type: "string", default: "3" },
    parallel: { type: "string", default: "4" },
    model: { type: "string" },
    keep: { type: "boolean", default: false },
  },
});

function positive(name: string, text: string): number {
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < 1)
    throw new Error(`--${name} must be a whole number of at least 1.`);
  return value;
}

function chosenTasks(names: string[]): readonly EvalTask[] {
  const unknown = names.find((n) => !EVAL_TASKS.some(({ name }) => name === n));
  if (unknown)
    throw new Error(
      `There is no task '${unknown}'. Use: ${EVAL_TASKS.map(({ name }) => name).join(", ")}.`,
    );
  return names.length === 0
    ? EVAL_TASKS
    : EVAL_TASKS.filter(({ name }) => names.includes(name));
}

/** Runs one attempt in its own project folder and process. */
async function runAttempt(
  task: EvalTask,
  env: Record<string, string | undefined>,
): Promise<Attempt> {
  const folder = await mkdtemp(join(tmpdir(), `eval-${task.name}-`));
  const workspace = join(folder, "project");
  const logPath = join(folder, "harness.log");
  for (const [path, content] of Object.entries(task.files)) {
    await mkdir(dirname(join(workspace, path)), { recursive: true });
    await writeFile(join(workspace, path), content);
  }
  const child = Bun.spawn(
    [
      process.execPath,
      resolve(import.meta.dir, "attempt.ts"),
      task.name,
      logPath,
    ],
    {
      cwd: workspace,
      env,
      stdout: "pipe",
      stderr: "pipe",
      timeout: ATTEMPT_TIMEOUT_MS,
    },
  );
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (values.keep) console.log(`${task.name}: ${folder}`);
  else await rm(folder, { recursive: true, force: true });
  const result = stdout.trim().split("\n").at(-1);
  if (result?.startsWith("{")) return JSON.parse(result) as Attempt;
  return {
    task: task.name,
    problem: "the attempt itself broke off",
    ending: "error",
    error: (stderr || "It ran out of time.").trim().slice(-500),
    falseDone: false,
    steps: 0,
    calls: 0,
    failedCalls: 0,
    repairedCalls: 0,
    summaries: 0,
    trimmedRequests: 0,
    wrongVerdict: false,
    repairs: 0,
    tokens: 0,
    outputTokens: 0,
    durationMs: 0,
    reply: "",
  };
}

const sum = (attempts: Attempt[], value: (a: Attempt) => number): number =>
  attempts.reduce((total, attempt) => total + value(attempt), 0);
const average = (attempts: Attempt[], value: (a: Attempt) => number): string =>
  (sum(attempts, value) / attempts.length).toFixed(1);

/** One row of the table: a task, or all of them. */
const row = (attempts: Attempt[]) => ({
  solved: `${attempts.filter(({ problem }) => !problem).length}/${attempts.length}`,
  "false done": attempts.filter(({ falseDone }) => falseDone).length,
  "broke off": attempts.filter(({ ending }) => ending === "error").length,
  "stopped early": attempts.filter(
    ({ ending }) => !["error", "end_turn"].includes(ending),
  ).length,
  steps: average(attempts, ({ steps }) => steps),
  calls: average(attempts, ({ calls }) => calls),
  failed: average(attempts, ({ failedCalls }) => failedCalls),
  repaired: sum(attempts, ({ repairedCalls }) => repairedCalls),
  summaries: sum(attempts, ({ summaries }) => summaries),
  trimmed: sum(attempts, ({ trimmedRequests }) => trimmedRequests),
  verified: attempts.filter(({ verdict }) => verdict === "verified").length,
  "not checked": attempts.filter(({ verdict }) => verdict === "not_checked")
    .length,
  "wrong verdict": attempts.filter(({ wrongVerdict }) => wrongVerdict).length,
  repairs: sum(attempts, ({ repairs }) => repairs),
  "k tokens": average(attempts, ({ tokens }) => tokens / 1000),
  seconds: average(attempts, ({ durationMs }) => durationMs / 1000),
});

const tasks = chosenTasks(positionals);
const runs = positive("runs", values.runs);
const env = {
  ...process.env,
  ...(values.model && { AI_MODEL: values.model, AI_FALLBACK_MODELS: "" }),
};
const { provider, model } = loadConfig(env);
console.log(`${provider}:${model}, ${tasks.length} tasks, ${runs} runs each`);

const attempts = await mapWithLimit(
  // All tasks once, then again: an early stop leaves something of every task.
  Array.from({ length: runs }, () => tasks).flat(),
  positive("parallel", values.parallel),
  async (task) => {
    const attempt = await runAttempt(task, env);
    const { problem, ending, error } = attempt;
    console.log(
      `${problem ? "✗" : "✓"} ${task.name}` +
        (problem ? ` (${ending}): ${error ?? problem}` : ""),
    );
    return attempt;
  },
);

const byTask = tasks.map(
  ({ name }) =>
    [name, row(attempts.filter(({ task }) => task === name))] as const,
);
console.table(Object.fromEntries([...byTask, ["all", row(attempts)]]));

const reportPath = resolve(
  import.meta.dir,
  `../../logs/evals/${new Date().toISOString().replaceAll(":", "-")}.jsonl`,
);
await mkdir(dirname(reportPath), { recursive: true });
await writeFile(
  reportPath,
  attempts
    .map((attempt) =>
      JSON.stringify({ model: `${provider}:${model}`, ...attempt }),
    )
    .join("\n") + "\n",
);
console.log(`Details: ${reportPath}`);
