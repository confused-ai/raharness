import { mapWithLimit } from "../concurrency";
import { workspaceState } from "./workspace-state";

const MAX_CHECKS_AT_ONCE = 8;

/** A call that only looked at files. `outcome` stands for what it returned. */
export type Read = { name: string; input: unknown; outcome: string };

/** What must still be as it was for a result to be right. */
export type Basis =
  /** Nothing that can be checked, such as for a web page: only its age counts. */
  | { kind: "time" }
  | { kind: "workspace"; state: string }
  | { kind: "reads"; reads: Read[] };

/** Makes a call again, and returns its outcome in the same form. */
export type Repeat = (read: Read) => Promise<string>;

export const shortHash = (text: string): string =>
  new Bun.CryptoHasher("sha256").update(text).digest("hex");

/** Checks one or more results. Looks at the whole workspace only once. */
export function basisChecker(
  workspace: string,
  repeat?: Repeat,
): (basis: Basis) => Promise<boolean> {
  let state: Promise<string | undefined> | undefined;
  return async (basis) => {
    if (basis.kind === "time") return true;
    if (basis.kind === "workspace")
      return (await (state ??= workspaceState(workspace))) === basis.state;
    if (!repeat) return false;
    let isSame = true;
    await mapWithLimit(basis.reads, MAX_CHECKS_AT_ONCE, async (read) => {
      if (isSame && (await repeat(read)) !== read.outcome) isSame = false;
    });
    return isSame;
  };
}
