import {
  CHECK_TASKS,
  checkModel,
  type CheckResult,
} from "../agent/model-check";
import { errorMessage } from "../errors";
import { modelKey, profileOf, useCheck } from "../model/profile";
import { saveModelCheck } from "../storage/model-checks";
import type { HarnessConfig } from "../types";
import type { Work } from "./work";

export const isModelCheck = (input: string): boolean =>
  /^\/model\s+check$/i.test(input);

/** What the result means for the user. */
function describe(
  { passed, writesCalls }: CheckResult,
  config: HarnessConfig,
): string {
  const failed = CHECK_TASKS.filter((task) => !passed.includes(task));
  const { contextTokens, source } = profileOf(config);
  const cannotCall = failed.includes(CHECK_TASKS[0]);
  return [
    `${passed.length} of ${CHECK_TASKS.length} tasks passed.`,
    writesCalls &&
      "It writes tool calls into its text. The harness reads them there.",
    `Context window in use: ${contextTokens.toLocaleString("en")} tokens (${source === "check" ? "measured now" : `from the ${source}`}).`,
    cannotCall &&
      "It could not call a tool. Use another model for work on files.",
    !cannotCall &&
      failed.length > 1 &&
      "Give it small tasks, one at a time, and check the results.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Runs /model check for the active model. Failures are shown, never thrown. */
export async function checkActiveModel(work: Work): Promise<void> {
  const { choice, session, view, spending, signal } = work;
  const { config } = choice.active;
  const spentBefore = spending.total;
  view.note(
    `Checking ${config.model} with ${CHECK_TASKS.length} short tasks. A local model can take some minutes.`,
  );
  try {
    const result = await checkModel(config, {
      spending,
      signal,
      onResult: (task, passed) => view.note(`${passed ? "✓" : "✗"} ${task}`),
    });
    const { writesCalls, ...found } = result;
    const check = { checkedAt: new Date().toISOString(), ...found };
    useCheck(config, check);
    view.note(describe(result, config));
    saveModelCheck(modelKey(config), check);
  } catch (error) {
    view.problem(
      signal.aborted
        ? "Stopped."
        : `The check could not be completed: ${errorMessage(error)}`,
    );
  } finally {
    session.addUsageSince(spentBefore, spending.total);
  }
}
