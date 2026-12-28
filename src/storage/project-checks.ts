import { z } from "zod";
import { checkSchema } from "../checks/find";
import { projectChecksFile } from "../paths";
import { readEntries, writeEntries } from "./json-file";

const savedSchema = z.object({
  /** What the project seemed to have when the user decided. */
  found: z.array(checkSchema),
  /** What the user wants to run, nothing if they want no checks. */
  use: z.array(checkSchema),
});

/** What the user has decided about the checks of a project. */
export type SavedChecks = z.infer<typeof savedSchema>;

export function loadChecks(
  workspace: string,
  file = projectChecksFile(),
): SavedChecks | undefined {
  const entry = readEntries(file).find(([folder]) => folder === workspace);
  return savedSchema.safeParse(entry?.[1]).data;
}

/** Without `checks` it forgets what was decided. */
export function saveChecks(
  workspace: string,
  checks: SavedChecks | undefined,
  file = projectChecksFile(),
): void {
  const { [workspace]: _, ...others } = Object.fromEntries(readEntries(file));
  writeEntries(file, checks ? { ...others, [workspace]: checks } : others);
}
