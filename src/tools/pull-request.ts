import { tmpdir } from "node:os";
import { z } from "zod";
import { defaultBranch, findOutgoing } from "../git/outgoing";
import { askGit, runOutside } from "../git/program";
import { printable } from "../printable";
import { containsSecret, hideSecrets } from "../secrets";
import { defineTool, flag, nonEmptyText, text } from "./tool";

const TIMEOUT_MS = 60_000;
const MAX_SHOWN_CHARS = 200;
const BRANCH_NAME = /^\w[\w./-]*$/;

/** Where a repository is, from any of the ways to write its address. */
export function repositoryOf(
  url: string,
): { host: string; owner: string; name: string } | undefined {
  const short = /^(?:[^@/\s]+@)?([\w.-]+):(?!\/)(.+)$/.exec(url);
  const parsed = short ? undefined : URL.parse(url);
  const host = short?.[1] ?? parsed?.hostname;
  const path = short?.[2] ?? parsed?.pathname;
  const parts = path
    ?.replace(/^\/|\/$/g, "")
    .replace(/\.git$/, "")
    .split("/");
  if (!host || parts?.length !== 2) return undefined;
  const [owner, name] = parts;
  const isSafe = [owner, name].every((part) => /^\w[\w.-]*$/.test(part));
  return isSafe ? { host, owner, name } : undefined;
}

async function plan(wantedBase?: string) {
  const { branch, head, remote, url } = await findOutgoing();
  const pushed = await askGit([
    "rev-parse",
    "--verify",
    "-q",
    `refs/remotes/${remote}/${branch}`,
  ]);
  if (pushed !== head)
    throw new Error(
      `The latest commits of '${branch}' are not at ${remote} yet. Push them first, with git_push.`,
    );
  const from = repositoryOf(url);
  // Whoever works in a fork has the original as `upstream`.
  const original = await askGit(["remote", "get-url", "upstream"]);
  const to = original ? repositoryOf(original) : from;
  if (!from || !to)
    throw new Error("The address of the remote is not one of GitHub.");
  const base =
    wantedBase || (await defaultBranch(original ? "upstream" : remote));
  if (base && !BRANCH_NAME.test(base))
    throw new Error(`'${base}' is not the name of a branch.`);
  const isFork = from.owner !== to.owner;
  if (!isFork && base === branch)
    throw new Error(
      `'${branch}' is the branch that the pull request would go to. Commit to a branch of its own first.`,
    );
  return {
    repository: `${to.host}/${to.owner}/${to.name}`,
    head: isFork ? `${from.owner}:${branch}` : branch,
    base,
  };
}

export const createPullRequest = defineTool({
  name: "create_pull_request",
  description:
    "Open a pull request on GitHub for the current branch, after git_push. The user is asked each time. Use it only when the user asked for a pull request.",
  input: z.object({
    title: nonEmptyText("What the change does, in one line."),
    body: text(
      "Markdown for the people who review it: what changes, why, and how it was checked.",
    ),
    base: z
      .string("must be a string.")
      .optional()
      .describe("The branch that it goes to. Default: the main one."),
    draft: flag("Set to true for a draft.").optional(),
  }),
  volatile: true,
  // It has to wait for a commit, and must not run if that failed.
  effect: () => ({ kind: "run-command" }),
  approvalReason: async ({ title, body, base: wanted }) => {
    const { repository, head, base } = await plan(wanted);
    return [
      `Opens a pull request at ${printable(repository, MAX_SHOWN_CHARS)}, from '${printable(head, MAX_SHOWN_CHARS)}' to ${base ? `'${printable(base, MAX_SHOWN_CHARS)}'` : "the main branch"}, with your GitHub account. Others can see it and may be notified.`,
      ...(containsSecret(`${title}\n${body}`)
        ? ["Warning: its text contains something that looks like a secret."]
        : []),
    ].join("\n");
  },
  run: async ({ title, body, base: wanted, draft }, { signal }) => {
    const { repository, head, base } = await plan(wanted);
    const { exitCode, stdout, stderr } = await runOutside(
      "gh",
      [
        "pr",
        "create",
        `--repo=${repository}`,
        `--head=${head}`,
        ...(base ? [`--base=${base}`] : []),
        `--title=${title}`,
        "--body-file=-",
        ...(draft ? ["--draft"] : []),
      ],
      // Away from the repository, whose settings it does not need.
      { cwd: tmpdir(), input: body, signal, timeoutMs: TIMEOUT_MS },
    );
    const output = hideSecrets(`${stdout}\n${stderr}`.trim());
    if (exitCode !== 0)
      throw new Error(
        `gh could not open the pull request (exit code ${exitCode}).${/auth login|authentication/i.test(output) ? " The user has to sign in first: gh auth login" : ""}\n${output}`,
      );
    return `Opened: ${output}`;
  },
});
