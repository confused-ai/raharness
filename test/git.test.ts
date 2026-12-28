import { beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmod, mkdir, mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approvalScope } from "../src/cli/approval";
import { alwaysAsks } from "../src/cli/judge";
import { shownUrl } from "../src/git/outgoing";
import { Toolbox, builtInTools } from "../src/tools";
import { repositoryOf } from "../src/tools/pull-request";
import { enterWorkspace } from "./support";

setDefaultTimeout(30_000);

const tools = new Toolbox(builtInTools);
let workspace: string;
let remote: string;

async function git(...args: string[]): Promise<string> {
  const child = Bun.spawn(["git", ...args], {
    cwd: workspace,
    stdout: "pipe",
    stderr: "pipe",
  });
  const text = await new Response(child.stdout).text();
  if ((await child.exited) !== 0)
    throw new Error(await new Response(child.stderr).text());
  return text.trim();
}

async function commit(file: string, text: string): Promise<string> {
  await Bun.write(join(workspace, file), text);
  await git("add", file);
  await git("commit", "-q", "-m", `Add ${file}`);
  return git("rev-parse", "HEAD");
}

const newFolder = async (): Promise<string> =>
  realpath(await mkdtemp(join(tmpdir(), "harness-remote-")));

beforeEach(async () => {
  workspace = await enterWorkspace();
  remote = await newFolder();
  await git("init", "-q", "-b", "main");
  await git("init", "-q", "--bare", remote);
  await git("config", "user.name", "Some Tester");
  await git("config", "user.email", "tester@example.com");
  await git("remote", "add", "origin", remote);
});

/** Asks and runs, as the agent loop does with a call that the user approves. */
async function run(name: string, input: object = {}) {
  const reason = await tools.approvalReason(name, input);
  const result = await tools.execute(name, input, { timeoutMs: 20_000 });
  return { reason, result };
}

const remoteHead = (branch: string) =>
  git("ls-remote", remote, `refs/heads/${branch}`);

test("commits in the sandbox carry the user's name", async () => {
  await Bun.write(join(workspace, "a.txt"), "a");
  const { result } = await run("run_command", {
    command: "git add a.txt && git commit -q -m first",
  });
  expect(result).toStartWith("exit code: 0");
  expect(await git("log", "--format=%an %ae %cn")).toBe(
    "Some Tester tester@example.com Some Tester",
  );
});

test("a push sends the commits that the user saw, to the branch of the same name", async () => {
  await commit("a.txt", "a");
  await git("switch", "-q", "-c", "feature");
  const head = await commit("b.txt", "b");
  const { reason, result } = await run("git_push");
  expect(reason).toContain(
    "Sends 2 commits of the branch 'feature', which is new",
  );
  expect(reason).toContain("Add b.txt");
  expect(reason).not.toContain("Warning");
  expect(result).toContain("Pushed 'feature'");
  expect(await remoteHead("feature")).toStartWith(head);
  expect(await remoteHead("main")).toBe("");
  expect(await git("rev-parse", "--abbrev-ref", "@{upstream}")).toBe(
    "origin/feature",
  );

  await commit("c.txt", "c");
  const next = await tools.approvalReason("git_push", {});
  expect(next).toContain("Sends 1 commit of the branch 'feature' to");
});

test("what was not shown to the user is not pushed", async () => {
  await commit("a.txt", "a");
  const input = {};
  const execute = () => tools.execute("git_push", input, { timeoutMs: 20_000 });
  expect(execute()).rejects.toThrow("Call this again");
  await tools.approvalReason("git_push", input);
  await commit("b.txt", "b");
  expect(execute()).rejects.toThrow("Call this again");
  expect(await remoteHead("main")).toBe("");
});

test("the user is warned about the main branch, secrets and settings that run programs", async () => {
  await git("config", "core.sshCommand", "touch /tmp/never");
  await commit(
    "key.txt",
    `token = "ghp_${"a1B2c3D4e5".repeat(4).slice(0, 36)}"`,
  );
  const reason = await tools.approvalReason("git_push", {});
  expect(reason).toContain("'main' is the branch that others build on");
  expect(reason).toContain("looks like a secret");
  expect(reason).toContain("core.sshcommand");
  expect(reason).not.toContain("ghp_a1B2");
});

test("the user is also warned about settings of one working tree", async () => {
  await commit("a.txt", "a");
  await git("config", "extensions.worktreeConfig", "true");
  await git("config", "--worktree", "gpg.ssh.program", "touch /tmp/never");
  const reason = await tools.approvalReason("git_push", {});
  expect(reason).toContain("gpg.ssh.program");
});

test("a remote whose address is a command does not run it", async () => {
  await commit("a.txt", "a");
  const ran = join(workspace, "remote-ran");
  await git("remote", "set-url", "origin", `ext::touch ${ran}`);
  await run("git_push").catch(() => undefined);
  expect(await Bun.file(ran).exists()).toBe(false);
});

test("a push never forces, and runs no hooks", async () => {
  await commit("a.txt", "a");
  const hook = join(workspace, ".git/hooks/pre-push");
  await Bun.write(hook, `#!/bin/sh\ntouch '${workspace}/hook-ran'\n`);
  await chmod(hook, 0o755);
  await run("git_push");
  expect(await Bun.file(join(workspace, "hook-ran")).exists()).toBe(false);

  const kept = await remoteHead("main");
  await git("commit", "-q", "--amend", "-m", "Rewritten");
  expect(run("git_push")).rejects.toThrow("do not try to force it");
  await Bun.sleep(0);
  expect(await remoteHead("main")).toBe(kept);
});

test("explains what is missing for a push", async () => {
  expect(run("git_push")).rejects.toThrow("no git commits");
  await commit("a.txt", "a");
  expect(run("git_push", { remote: "other" })).rejects.toThrow(
    "There is no remote named 'other'",
  );
  expect(run("git_push", { remote: "--exec=x" })).rejects.toThrow(
    "not the name of a remote",
  );
  await git("switch", "-q", "--detach");
  expect(run("git_push")).rejects.toThrow("detached HEAD");
});

test("a pull request needs a pushed branch, and the text goes to gh as it is", async () => {
  // Stands in for gh, and lies outside the workspace like the real one.
  const bin = await newFolder();
  await Bun.write(
    join(bin, "gh"),
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${bin}/args'\ncat > '${bin}/body'\necho https://github.com/some/repo/pull/7\n`,
  );
  await chmod(join(bin, "gh"), 0o755);
  const before = Bun.env.PATH;
  Bun.env.PATH = `${bin}:${before}`;
  try {
    await commit("a.txt", "a");
    await run("git_push");
    await git("switch", "-q", "-c", "feature");
    const head = await commit("b.txt", "b");
    const input = {
      title: '--web "$(touch x)"',
      body: "Why:\n- `x`",
      base: "main",
      draft: true,
    };
    expect(run("create_pull_request", input)).rejects.toThrow(
      "Push them first",
    );
    await run("git_push");
    // From here on it looks like a repository at GitHub.
    await git("remote", "set-url", "origin", "git@github.com:some/repo.git");
    expect(await git("rev-parse", "origin/feature")).toBe(head);
    const { reason, result } = await run("create_pull_request", input);
    expect(reason).toContain(
      "at github.com/some/repo, from 'feature' to 'main'",
    );
    expect(result).toContain("/pull/7");
    expect((await Bun.file(join(bin, "args")).text()).split("\n")).toEqual([
      "pr",
      "create",
      "--repo=github.com/some/repo",
      "--head=feature",
      "--base=main",
      '--title=--web "$(touch x)"',
      "--body-file=-",
      "--draft",
      "",
    ]);
    expect(await Bun.file(join(bin, "body")).text()).toBe(input.body);
    expect(
      run("create_pull_request", { ...input, base: "feature" }),
    ).rejects.toThrow("a branch of its own first");
  } finally {
    Bun.env.PATH = before;
  }
});

test("programs that an agent put into the workspace are not started", async () => {
  await commit("a.txt", "a");
  const bin = join(workspace, "node_modules/.bin");
  await mkdir(bin, { recursive: true });
  await Bun.write(join(bin, "git"), "#!/bin/sh\necho planted\n");
  await chmod(join(bin, "git"), 0o755);
  const before = Bun.env.PATH;
  Bun.env.PATH = `${bin}:${before}`;
  try {
    expect(await tools.approvalReason("git_push", {})).toContain("Add a.txt");
  } finally {
    Bun.env.PATH = before;
  }
});

test("only the user can agree to a push or a pull request, each time", () => {
  for (const name of ["git_push", "create_pull_request"]) {
    const call = { type: "tool_use" as const, id: "1", name, input: {} };
    expect(alwaysAsks(call)).toBe(true);
    expect(approvalScope(call)).toBeUndefined();
  }
});

test("reads addresses of repositories, and hides tokens in them", () => {
  const some = { host: "github.com", owner: "some", name: "repo" };
  expect(repositoryOf("git@github.com:some/repo.git")).toEqual(some);
  expect(repositoryOf("https://x:token@github.com/some/repo")).toEqual(some);
  expect(repositoryOf("ssh://git@github.com/some/repo.git")).toEqual(some);
  expect(repositoryOf("/some/folder")).toBeUndefined();
  expect(repositoryOf("https://github.com/some/repo/more")).toBeUndefined();
  expect(shownUrl("https://x:token@github.com/some/repo")).toBe(
    "https://github.com/some/repo",
  );
});
