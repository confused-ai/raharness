import { containsSecret, isSensitivePath } from "../secrets";
import { askGit, runGit } from "./program";

const REMOTE_NAME = /^\w[\w./-]*$/;
const MAX_CHECKED_CHARS = 400_000;
/** Settings of a repository with which git starts a program for a push. */
const STARTS_PROGRAMS =
  /^(?:core\.(?:sshcommand|gitproxy|askpass|alternaterefscommand)|gpg\.(?:.*\.)?program|gpg\.ssh\.defaultkeycommand|credential\..*helper|remote\..*\.(?:receivepack|vcs)|include\.path|includeif\..*)$/i;

/** What a push of the current branch would send, and where. */
export type Outgoing = {
  branch: string;
  head: string;
  remote: string;
  url: string;
  /** False if the remote does not have the branch, as far as is known here. */
  isKnown: boolean;
  /** The branch that others build on, as far as is known here. */
  isDefault: boolean;
  /** One line per commit, the latest first. */
  commits: string[];
  /** What the user should know before they agree. */
  warnings: string[];
};

/** The address without a name or token in it. */
export function shownUrl(url: string): string {
  const parsed = URL.parse(url);
  if (!parsed?.password && !parsed?.username) return url;
  parsed.username = "";
  parsed.password = "";
  return parsed.href;
}

/** The branch that others build on, by what was last fetched. */
export async function defaultBranch(
  remote: string,
): Promise<string | undefined> {
  const ref = await askGit(["symbolic-ref", `refs/remotes/${remote}/HEAD`]);
  return ref?.slice(`refs/remotes/${remote}/`.length);
}

/** Looks for things that should not leave this computer. */
async function secretsIn(range: string[]): Promise<string[]> {
  const [names, changes] = await Promise.all([
    askGit(["log", "--format=", "--name-only", "-z", ...range, "--"]),
    runGit(["log", "-p", "--no-ext-diff", "--no-textconv", ...range, "--"]),
  ]);
  const files = new Set(
    (names ?? "").split("\0").filter((path) => path && isSensitivePath(path)),
  );
  return [
    ...(files.size > 0
      ? [
          `It contains files that usually hold secrets: ${[...files].join(", ")}`,
        ]
      : []),
    ...(containsSecret(changes.stdout)
      ? ["It contains text that looks like a secret"]
      : []),
    ...(changes.exitCode !== 0 || changes.stdout.length >= MAX_CHECKED_CHARS
      ? ["Not all of it could be checked for secrets"]
      : []),
  ];
}

/** Settings outside the user's own that would run something. */
async function programsIn(): Promise<string[]> {
  const list = await askGit([
    "config",
    "--show-scope",
    "--name-only",
    "--list",
  ]);
  return (list ?? "").split("\n").flatMap((line) => {
    const [scope, key = ""] = line.split("\t");
    const isOfRepository = scope === "local" || scope === "worktree";
    return isOfRepository && STARTS_PROGRAMS.test(key) ? [key] : [];
  });
}

export async function findOutgoing(wanted?: string): Promise<Outgoing> {
  const head = await askGit(["rev-parse", "--verify", "HEAD"]);
  if (!head) throw new Error("This folder has no git commits to push.");
  const branch = await askGit(["symbolic-ref", "--short", "-q", "HEAD"]);
  if (!branch)
    throw new Error(
      "No branch is checked out (detached HEAD). Create one first: git switch -c <name>",
    );
  const setting = (key: string) => askGit(["config", "--get", key]);
  const remote =
    wanted ||
    (await setting(`branch.${branch}.pushRemote`)) ||
    (await setting("remote.pushDefault")) ||
    (await setting(`branch.${branch}.remote`)) ||
    "origin";
  if (!REMOTE_NAME.test(remote))
    throw new Error(`'${remote}' is not the name of a remote.`);
  const url = await askGit(["remote", "get-url", "--push", remote]);
  if (!url)
    throw new Error(
      `There is no remote named '${remote}'. The user can add one with: git remote add ${remote} <address>`,
    );
  const tracked = `refs/remotes/${remote}/${branch}`;
  const isKnown =
    (await askGit(["rev-parse", "--verify", "-q", tracked])) !== undefined;
  const range = isKnown
    ? ["HEAD", `^${tracked}`]
    : ["HEAD", "--not", `--remotes=${remote}`];
  const [log, standard, secrets, programs] = await Promise.all([
    askGit(["log", "--format=%h %s", ...range, "--"]),
    defaultBranch(remote),
    secretsIn(range),
    programsIn(),
  ]);
  const isDefault = standard
    ? standard === branch
    : /^(?:main|master|trunk|develop)$/.test(branch);
  return {
    branch,
    head,
    remote,
    url,
    isKnown,
    isDefault,
    commits: (log ?? "").split("\n").filter(Boolean),
    warnings: [
      ...(isDefault ? [`'${branch}' is the branch that others build on`] : []),
      ...secrets,
      ...(programs.length > 0
        ? [
            `The repository's own settings start programs: ${programs.join(", ")}`,
          ]
        : []),
    ],
  };
}
