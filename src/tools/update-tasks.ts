import { z } from "zod";
import { defineTool, nonEmptyText } from "./tool";

const STATUSES = ["pending", "in_progress", "done"] as const;

export type Task = { task: string; status: (typeof STATUSES)[number] };

const input = z.object({
  tasks: z
    .array(
      z.object({
        task: nonEmptyText("What to do, in a few words."),
        status: z.enum(STATUSES, `must be one of: ${STATUSES.join(", ")}.`),
      }),
      "must be a list of tasks.",
    )
    .min(1, "must have at least one task.")
    .max(20, "must have at most 20 tasks.")
    .describe("The complete list, in the order of the work."),
});

/** The list in a call, or undefined if the call is invalid. */
export const tasksIn = (rawInput: unknown): Task[] | undefined =>
  input.safeParse(rawInput).data?.tasks;

/** Has no effect of its own: the interface shows the list in the call. */
export const updateTasks = defineTool({
  name: "update_tasks",
  readOnly: true,
  description:
    "Show the user a list of the tasks you are working through, and keep it up to date. Use it for work with three or more steps, not for anything simpler. Send the complete list each time: when you start, whenever a task is done, and when the tasks change. Send it in the same reply as your other calls, not in a reply of its own. Exactly one task is in_progress while you work.",
  input,
  run: async ({ tasks }) => {
    const done = tasks.filter(({ status }) => status === "done").length;
    return `The list is updated: ${done} of ${tasks.length} done.`;
  },
});
