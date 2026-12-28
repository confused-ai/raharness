import { z } from "zod";
import { defineTool, nonEmptyText } from "./tool";

const STATUSES = ["pending", "in_progress", "done", "needs_user"] as const;
const MAX_PARTS = 60;

export type PartStatus = (typeof STATUSES)[number];
export type Parts = {
  file?: string;
  parts: { name: string; status: PartStatus; note?: string }[];
};

const input = z.object({
  file: nonEmptyText("The file being made, if any.").optional(),
  parts: z
    .array(
      z.object({
        name: nonEmptyText("Its title, a few words."),
        status: z.enum(STATUSES, `must be one of: ${STATUSES.join(", ")}.`),
        note: nonEmptyText("For needs_user: what is missing.").optional(),
      }),
      "must be a list of parts.",
    )
    .min(1, "must have at least one part.")
    .max(MAX_PARTS, `must have at most ${MAX_PARTS} parts.`)
    .describe("All parts, in order."),
});

/** The parts in a call, or undefined if the call is invalid. */
export const partsIn = (rawInput: unknown): Parts | undefined =>
  input.safeParse(rawInput).data;

/** Has no effect of its own: the interface shows the parts in the call. */
export const updateParts = defineTool({
  name: "update_parts",
  readOnly: true,
  description:
    "Show the user the numbered parts of what you make: sections, slides, pages, screens, files or steps. Only for three or more. List them before writing, with all of them in the same order each time, as the user names them by number. Send it in the same reply as your other calls, never in a reply of its own. A part written as a heading or a file is marked on its own. Set needs_user where you need something from them, and go on with the rest.",
  input,
  run: async ({ parts }) => {
    const done = parts.filter(({ status }) => status === "done").length;
    return `The user sees the parts: ${done} of ${parts.length} done.`;
  },
});
