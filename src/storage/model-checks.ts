import { z } from "zod";
import { modelChecksFile } from "../paths";
import { readEntries, writeEntries } from "./json-file";

const check = z.object({
  checkedAt: z.string(),
  /** The tasks that the model passed, for the user. */
  passed: z.array(z.string()),
  toolCalls: z.enum(["native", "text"]).optional(),
  /** The longest prompt that the model still knew the start of. */
  contextTokens: z.int().positive().optional(),
});

/** What /model check found out about a model. */
export type ModelCheck = z.infer<typeof check>;

/** By model. Entries that cannot be used are left out. */
export function loadModelChecks(
  file = modelChecksFile(),
): Record<string, ModelCheck> {
  return Object.fromEntries(
    readEntries(file).flatMap(([model, value]) => {
      const { data } = check.safeParse(value);
      return data ? [[model, data]] : [];
    }),
  );
}

export function saveModelCheck(
  model: string,
  result: ModelCheck,
  file = modelChecksFile(),
): void {
  writeEntries(file, { ...loadModelChecks(file), [model]: result });
}
