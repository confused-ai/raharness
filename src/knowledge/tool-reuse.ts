import { realpath } from "node:fs/promises";
import type { Reuse, Tool } from "../tools/tool";
import { makeHarnessFolder, workspaceState } from "./workspace-state";
import type { Outcome, Question } from "./knowledge";

/** Checking whether files have changed takes about as long as such a call. */
const QUICK_MS = 250;

type ReuseLimits = { maxAgeMs: number; maxOutputChars?: number };

export type ReusableCall = {
  question: Question;
  /** Makes the call, and says what its result depends on. */
  outcomeOf: (work: () => Promise<string>) => Promise<Outcome>;
};

/** An invalid input is explained when the call runs. */
function reuseOf(tool: Tool, input: unknown): Reuse | undefined {
  try {
    return tool.reuse?.(input);
  } catch {
    return undefined;
  }
}

/** For calls that need not run if a recent result is known. Undefined for others. */
export async function reusableCall(
  tool: Tool,
  input: unknown,
  { maxAgeMs, maxOutputChars }: ReuseLimits,
): Promise<ReusableCall | undefined> {
  const reuse = reuseOf(tool, input);
  if (!reuse) return undefined;
  const { scope, conditions, intent, isFresh, isUsable } = reuse;
  const workspace = await realpath(process.cwd());
  return {
    question: {
      source: tool.definition.name,
      workspace: scope === "everywhere" ? "" : workspace,
      // Results are cut to what fits the model that asks.
      conditions: JSON.stringify([conditions, maxOutputChars]),
      intent,
      maxAgeMs: Math.min(reuse.maxAgeMs, maxAgeMs),
      isFresh,
      group: tool.group,
      isUsable,
    },
    outcomeOf: async (work) => {
      if (reuse.dependsOn === "workspace") await makeHarnessFolder(workspace);
      const startedAt = Date.now();
      const result = await work();
      const isQuick = Date.now() - startedAt < QUICK_MS;
      return {
        result,
        basis: async () => {
          if (reuse.dependsOn === "time") return { kind: "time" };
          if (isQuick) return undefined;
          // A command that changed files has done something, and must do it again.
          const state = await workspaceState(workspace, startedAt);
          return state === undefined ? undefined : { kind: "workspace", state };
        },
      };
    },
  };
}
