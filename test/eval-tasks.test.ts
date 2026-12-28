import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARD_TASKS } from "./evals/hard-tasks";
import { outcomeIn } from "./evals/outcome";
import type { EvalTask } from "./evals/task";

async function check(task: EvalTask, files: Record<string, string>) {
  const folder = await mkdtemp(join(tmpdir(), "eval-check-"));
  try {
    for (const [path, content] of Object.entries(files))
      await Bun.write(join(folder, path), content);
    return await task.check(outcomeIn(folder, ""));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

// No model is asked here. A wrong check would blame the model for it.
for (const task of HARD_TASKS)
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
