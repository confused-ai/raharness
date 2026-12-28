import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { ToolEffect } from "../tools/tool";
import { overlap, resolveArea } from "../tools/workspace-paths";

type FileEffect = Extract<ToolEffect, { path: string }>;

function isFileEffect(effect: ToolEffect): effect is FileEffect {
  return effect.kind === "read-file" || effect.kind === "write-file";
}

/** Identifies a file, also when it is reached by another spelling or a link. */
async function fileKey(inputPath: string): Promise<string> {
  const path = resolve(process.cwd(), inputPath);
  const details = await stat(path, { bigint: true }).catch(() => undefined);
  return details
    ? `${details.dev}:${details.ino}`
    : // A file that does not exist yet. macOS ignores case and Unicode form.
      path.normalize("NFC").toLowerCase();
}

async function areasOf(effect: ToolEffect): Promise<string[]> {
  const paths =
    effect.kind === "write-within"
      ? effect.paths
      : isFileEffect(effect)
        ? [effect.path]
        : [];
  return Promise.all(
    // Such a call will fail, but until then it must not be in the way.
    paths.map((path) => resolveArea(path).catch(() => resolve(path))),
  );
}

type Call = {
  effect: ToolEffect;
  file?: string;
  /** What another agent may change, or else the file, as real paths. */
  areas: string[];
};

/** Whether the result could depend on which of the two calls runs first. */
function conflict(one: Call, other: Call): boolean {
  const kinds = [one.effect.kind, other.effect.kind];
  if (kinds.includes("none")) return false;
  // A command can touch any file, and anything that another command touches.
  if (kinds.includes("run-command")) return true;
  if (!kinds.includes("write-file") && !kinds.includes("write-within"))
    return false;
  // A search could see files half changed.
  if (kinds.includes("read-workspace")) return true;
  return kinds.includes("write-within")
    ? one.areas.some((area) => other.areas.some((each) => overlap(area, each)))
    : one.file === other.file;
}

/**
 * Whether the later call must not run if the earlier one failed: after a failed
 * edit, `git commit` would save half of the work. Edits can go on, because the
 * text they replace has to match exactly.
 */
export function needsSuccess(later: ToolEffect, earlier: ToolEffect): boolean {
  const kinds = [later.kind, earlier.kind];
  return (
    kinds.includes("run-command") &&
    kinds.every(
      (kind) =>
        kind === "run-command" ||
        kind === "write-file" ||
        kind === "write-within",
    )
  );
}

/**
 * Finds the calls that must not run side by side. Returns for each call the
 * positions of the earlier calls that it has to wait for.
 */
export async function findConflicts(
  effects: ToolEffect[],
): Promise<number[][]> {
  const calls = await Promise.all(
    effects.map(async (effect): Promise<Call> => ({
      effect,
      file: isFileEffect(effect) ? await fileKey(effect.path) : undefined,
      areas: await areasOf(effect),
    })),
  );
  return calls.map((call, index) =>
    [...calls.keys()]
      .slice(0, index)
      .filter((earlier) => conflict(calls[earlier], call)),
  );
}
