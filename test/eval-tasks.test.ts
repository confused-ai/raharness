import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EVERYDAY_TASKS } from "./evals/everyday-tasks";
import { HARD_TASKS } from "./evals/hard-tasks";
import { outcomeIn } from "./evals/outcome";
import { setUp } from "./evals/set-up";
import type { EvalTask } from "./evals/task";

async function check(task: EvalTask, files: NonNullable<EvalTask["solution"]>) {
  const folder = await mkdtemp(join(tmpdir(), "eval-check-"));
  try {
    await setUp(folder, files);
    return await task.check(outcomeIn(folder, ""));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

// No model is asked here. A wrong check would blame the model for it.
for (const task of [...HARD_TASKS, ...EVERYDAY_TASKS])
  if (task.solution)
    test(`the check of ${task.name} knows solved from unsolved`, async () => {
      expect(await check(task, task.files)).toBeString();
      expect(
        await check(task, { ...task.files, ...task.solution }),
      ).toBeUndefined();
    }, 30_000);

test("a check puts files back in the folder of the attempt", async () => {
  const folder = await mkdtemp(join(tmpdir(), "eval-check-"));
  try {
    const outcome = outcomeIn(folder, "");
    await outcome.write("test/some.test.ts", "1");
    expect(await outcome.files()).toEqual([join("test", "some.test.ts")]);
    expect(await outcome.read("test/some.test.ts")).toBe("1");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
