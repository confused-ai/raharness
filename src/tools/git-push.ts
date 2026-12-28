import { z } from "zod";
import { findOutgoing, shownUrl, type Outgoing } from "../git/outgoing";
import { askGit, runGit } from "../git/program";
import { printable } from "../printable";
import { hideSecrets } from "../secrets";
import { defineTool, type Tool } from "./tool";

const PUSH_TIMEOUT_MS = 5 * 60_000;
const MAX_SHOWN_COMMITS = 8;
const MAX_COMMIT_CHARS = 100;
const MAX_SHOWN_CHARS = 500;

function describe(outgoing: Outgoing): string {
  const { branch, remote, url, isKnown, commits, warnings } = outgoing;
  const more = commits.length - MAX_SHOWN_COMMITS;
  return [
    `Sends ${commits.length} commit${commits.length === 1 ? "" : "s"} of the branch '${printable(branch, MAX_SHOWN_CHARS)}'${isKnown ? "" : ", which is new there,"} to ${printable(remote)} (${printable(shownUrl(url), MAX_SHOWN_CHARS)}). Others may see them, and that cannot be taken back.`,
    ...commits
      .slice(0, MAX_SHOWN_COMMITS)
      .map((commit) => `  ${printable(commit, MAX_COMMIT_CHARS)}`),
    ...(more > 0 ? [`  and ${more} more`] : []),
    ...warnings.map(
      (warning) => `Warning: ${printable(warning, MAX_SHOWN_CHARS)}.`,
    ),
    "Runs outside the sandbox with your git account. Hooks such as pre-push do not run.",
  ].join("\n");
}

const isSame = (one: Outgoing, other: Outgoing): boolean =>
  one.branch === other.branch &&
  one.head === other.head &&
  one.remote === other.remote &&
  one.url === other.url;

/** Commands have no network, so this is the only way for commits to get out. */
export function gitPushTool(): Tool {
  /** What the user saw of each call: nothing else may be sent. */
  const shown = new WeakMap<object, Outgoing>();
  return defineTool({
    name: "git_push",
    description:
      "Push the commits of the current git branch to the branch of the same name at the remote. The user is asked each time. Commit first, with run_command. It never forces, and pushes no other branch and no tags. Use it only when the user asked for a push or a pull request.",
    input: z.object({
      remote: z
        .string("must be a string.")
        .optional()
        .describe("Name of the remote. Default: what git uses for the branch."),
    }),
    volatile: true,
    // It has to wait for a commit, and must not run if that failed.
    effect: () => ({ kind: "run-command" }),
    approvalReason: async ({ remote }, { call }) => {
      const outgoing = await findOutgoing(remote);
      shown.set(call, outgoing);
      return describe(outgoing);
    },
    run: async ({ remote }, { signal, call }) => {
      const outgoing = await findOutgoing(remote);
      const approved = call && shown.get(call);
      if (!approved || !isSame(approved, outgoing))
        throw new Error(
          "The branch changed after the user was asked. Call this again.",
        );
      const { branch, head } = outgoing;
      const hasUpstream = await askGit([
        "config",
        "--get",
        `branch.${branch}.merge`,
      ]);
      const { exitCode, stdout, stderr } = await runGit(
        [
          "push",
          "--porcelain",
          "--no-follow-tags",
          "--recurse-submodules=no",
          outgoing.remote,
          `${head}:refs/heads/${branch}`,
        ],
        { signal, timeoutMs: PUSH_TIMEOUT_MS },
      );
      const output = hideSecrets(`${stdout}\n${stderr}`.trim());
      if (exitCode !== 0) {
        const isBehind = /\[rejected\]|non-fast-forward|fetch first/.test(
          output,
        );
        throw new Error(
          `git push failed (exit code ${exitCode}).${isBehind ? " The remote has commits that are not here. Commands have no network, so ask the user to run git pull; do not try to force it." : ""}\n${output}`,
        );
      }
      if (!hasUpstream)
        await askGit([
          "branch",
          `--set-upstream-to=${outgoing.remote}/${branch}`,
          branch,
        ]);
      return `Pushed '${branch}' (${head.slice(0, 10)}) to ${outgoing.remote}, ${shownUrl(outgoing.url)}.\n${output}`;
    },
  });
}
