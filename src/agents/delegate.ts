import { z } from "zod";
import { limitOutput } from "../tools/output";
import {
  FRESH,
  defineTool,
  flag,
  nonEmptyText,
  type Tool,
} from "../tools/tool";
import type { Agent } from "./agent";

export const DELEGATE = "delegate";

/** Lets an agent give a task to another one. `ToolContext.runAgent` does the work. */
export function delegateTool(agents: Map<string, Agent>): Tool {
  const list = [...agents.values()]
    .map(({ name, description }) => `- ${name}: ${description}`)
    .join("\n");
  return defineTool({
    name: DELEGATE,
    description: `Give a task to another agent. It starts with an empty conversation and returns only its final answer. Use this for parts of a large task that do not depend on each other, for work whose details would fill up this conversation, or for a second opinion: ask two agents and compare. Calls in the same step run side by side, unless one has full_access or two may change the same file. To split up a large change, first settle what the parts share, such as names and types, then give each agent its own files with changes. For small tasks, do the work yourself.\nAgents:\n${list}`,
    input: z.object({
      agent: z
        .enum([...agents.keys()], "must be the name of an agent.")
        .describe("Which agent does the task"),
      task: nonEmptyText(
        "Everything the agent needs to know: it cannot see this conversation or ask questions. Say what it should return.",
      ),
      changes: z
        .array(
          nonEmptyText("Relative path of a file or folder."),
          "must be a list of paths.",
        )
        .describe(
          "Files and folders that the agent may create and change, but without running commands. Not needed with full_access.",
        )
        .optional(),
      full_access: flag(
        "Set to true if the agent must run commands, or use other tools that can change something. Without it and changes, it only gets tools that read.",
      ).optional(),
      fresh: flag(FRESH).optional(),
    }),
    volatile: true,
    effect: ({ full_access, changes = [] }) =>
      full_access
        ? { kind: "run-command" }
        : changes.length > 0
          ? { kind: "write-within", paths: changes }
          : { kind: "read-workspace" },
    run: async (
      { agent, task, changes, full_access = false, fresh },
      { runAgent, maxOutputChars, addNote },
    ) => {
      if (!runAgent) throw new Error("Other agents are not available here.");
      const { text, note } = await runAgent({
        agent,
        task,
        fullAccess: full_access,
        changes: !full_access && changes?.length ? changes : undefined,
        isFresh: fresh,
      });
      if (note) addNote?.(note);
      return limitOutput(text, maxOutputChars);
    },
  });
}
