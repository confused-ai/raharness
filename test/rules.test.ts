import { afterEach, expect, test } from "bun:test";
import { mkdir, readFile, symlink } from "node:fs/promises";
import { join } from "node:path";
import { judgeOf } from "../src/cli/judge";
import { Permissions, type Mode } from "../src/cli/permissions";
import { replyTo } from "../src/cli/reply";
import type { ApprovalRequest } from "../src/cli/view";
import { loadConfig } from "../src/config";
import { flushLogs } from "../src/logger";
import {
  isPlainlyStarting,
  parseCommand,
  seemsToRun,
} from "../src/permissions/command-words";
import { loadRules } from "../src/permissions/load";
import { OutsideText } from "../src/permissions/outside";
import { parseRules, Rules } from "../src/permissions/rules";
import type { Message, ToolUseBlock } from "../src/types";
import {
  answer,
  call,
  enterWorkspace,
  executeTool,
  lastMessage,
  silentView,
  startModel,
  startTestWork,
} from "./support";

const home = process.cwd();
afterEach(() => process.chdir(home));

const use = (name: string, input: unknown = {}): ToolUseBlock => ({
  type: "tool_use",
  id: "1",
  name,
  input,
});
const command = (text: string, more = {}) =>
  use("run_command", { command: text, ...more });

const rulesOf = (rules: object): Rules =>
  new Rules([parseRules("your rules", JSON.stringify(rules))]);

const caller = { agent: "general", requestId: "request-1" };

function setUp(rules: object, mode: Mode = "manual", outside?: OutsideText) {
  const events: string[] = [];
  const permissions = new Permissions(rulesOf(rules));
  permissions.mode = mode;
  const approver = permissions.approver({
    ...caller,
    view: Object.assign(silentView(), {
      approve: async ({ reason, scope }: ApprovalRequest) => {
        events.push(`asked: ${reason} [${scope ?? "every time"}]`);
        return { approved: true as const, always: true };
      },
      allowed: async () => void events.push("allowed"),
    }),
    signal: new AbortController().signal,
    outside: outside ?? new OutsideText(),
    judge: async () => {
      events.push("judged");
      return true;
    },
  });
  const ask = async (each: ToolUseBlock) => {
    events.length = 0;
    const result = await approver(each, "Reason.");
    return result === true ? events.join(", ") : result;
  };
  return { permissions, ask };
}

test("a command is taken apart into the programs that it starts", () => {
  const programs = (text: string) => parseCommand(text).programs;
  expect(programs(`git commit -m 'a; b' "c d" e\\ f`)).toEqual([
    ["git", "commit", "-m", "a; b", "c d", "e f"],
  ]);
  expect(programs("cd x && make 2>&1 >log | tail -n 3")).toEqual([
    ["cd", "x"],
    ["make"],
    ["tail", "-n", "3"],
  ]);
  expect(programs('echo "$(git push)" `whoami`')).toEqual([
    ["git", "push"],
    ["whoami"],
    ["echo", "", ""],
  ]);
});

test("only one plain command can be allowed by its first words", () => {
  const allowed = (text: string) => isPlainlyStarting(text, ["bun", "test"]);
  for (const text of ["bun test", "bun  test 'a b'", "bun test \\\n x.ts"])
    expect(allowed(text)).toBe(true);
  for (const text of [
    "bun testing",
    "bun",
    "bun x test",
    "A=1 bun test",
    "bun test; rm x",
    "bun test && rm x",
    "bun test || rm x",
    "bun test | sh",
    "bun test &",
    "bun test\nrm x",
    "bun test $(rm x)",
    "bun test `rm x`",
    'bun test "$(rm x)"',
    "bun test $X",
    "bun test > package.json",
    "bun test < x",
    "bun test <(rm x)",
    "bun test 'x",
    "(bun test)",
    "",
  ])
    expect([text, allowed(text)]).toEqual([text, false]);
});

test("a forbidden command is also found inside of others", () => {
  const found = (text: string) => seemsToRun(text, ["git", "push"]);
  for (const text of [
    "git push origin main",
    "/usr/bin/git push",
    "GIT push",
    "git -C sub push",
    "git -c a=b --no-pager push",
    "cd x && git push",
    "A=1 git push",
    "sudo -u me git push",
    "timeout 10 git push",
    "bash -c 'cd x; git push'",
    "sh -c \"bash -c 'git push'\"",
    "echo $(git push)",
    "if git push; then echo x; fi",
    "ls | xargs -n1 git push",
  ])
    expect([text, found(text)]).toEqual([text, true]);
  for (const text of [
    "git status",
    "git commit -m 'git push'",
    "echo git push",
    "git stash push",
    "git pushed",
  ])
    expect([text, found(text)]).toEqual([text, false]);
});

test("taking a command apart stays fast", () => {
  const start = performance.now();
  for (const part of ["-x ", "git ", "'a b' ", "a;", "$(", "`a` ", "eval "])
    try {
      seemsToRun(`eval git ${part.repeat(5_000)}`, ["git", "push"]);
    } catch (error) {
      // The call fails then, so nothing runs that was not checked.
      expect(error).toBeInstanceOf(RangeError);
    }
  expect(performance.now() - start).toBeLessThan(2_000);
});

test("paths are compared as they are, not as they are written", async () => {
  const root = await enterWorkspace();
  await mkdir("migrations/old", { recursive: true });
  await symlink("migrations", "link");
  const matches = async (
    decision: "deny" | "allow",
    pattern: string,
    path: string,
  ) => {
    const rules = rulesOf({ [decision]: [{ tool: "*", path: pattern }] });
    return Boolean(
      await rules.find(decision, use("write_file", { path, content: "" })),
    );
  };
  for (const path of [
    "migrations/a.sql",
    "./migrations/new/a.sql",
    "src/../migrations/a.sql",
    join(root, "migrations", "a.sql"),
    "link/a.sql",
    "MIGRATIONS/a.sql",
  ])
    expect([path, await matches("deny", "migrations/**", path)]).toEqual([
      path,
      true,
    ]);
  expect(await matches("deny", "migrations", "migrations/old/a")).toBe(true);
  expect(await matches("deny", "migrations/", "migrations/old/a")).toBe(true);
  expect(await matches("deny", "migrations", "migrations2/a")).toBe(false);
  // On macOS both would become the same folder.
  expect(await matches("deny", "not-yet/**", "Not-Yet/a.sql")).toBe(true);

  expect(await matches("allow", "link/**", "link/a.sql")).toBe(false);
  expect(await matches("allow", "migrations/**", "MIGRATIONS/a")).toBe(false);
  expect(await matches("allow", "docs/**", "docs/../src/a")).toBe(false);
  expect(await matches("allow", "*", "docs/a.md")).toBe(false);
  expect(await matches("allow", "docs/**/*.md", "docs/x/a.md")).toBe(true);
});

test("sites are compared by their name", async () => {
  const find = async (decision: "deny" | "allow", site: string, url: string) =>
    Boolean(
      await rulesOf({ [decision]: [{ tool: "fetch_url", site }] }).find(
        decision,
        use("fetch_url", { url }),
      ),
    );
  expect(await find("allow", "bun.com", "https://BUN.com/docs")).toBe(true);
  expect(await find("allow", "bun.com", "https://x.bun.com/")).toBe(false);
  expect(await find("allow", "*.bun.com", "https://x.bun.com/")).toBe(true);
  expect(await find("allow", "bun.com", "https://bun.com.evil.io/")).toBe(
    false,
  );
  expect(await find("allow", "bun.com", "https://bun.com@evil.io/")).toBe(
    false,
  );
  expect(await find("deny", "bun.com", "https://x.bun.com./")).toBe(true);
});

test("a rule that could never have an effect is a mistake", () => {
  const read = (rule: object) => () => rulesOf({ allow: [rule] });
  expect(read({ tool: "write_file", starts: ["git"] })).toThrow("works only");
  expect(read({ tool: "run_command", path: "src/**" })).toThrow("works only");
  expect(read({ tool: "write_file", path: "/etc/**" })).toThrow("in the proj");
  expect(read({ tool: "write_file", path: "../x" })).toThrow("in the project");
  expect(read({ tool: "write_file", paths: "src/**" })).toThrow("paths");
  expect(read({ tool: "fetch_url", site: "https://a.b" })).toThrow("a name");
  expect(() => rulesOf({ allowed: [] })).toThrow("allowed");
  expect(
    rulesOf({ deny: [{ tool: "write_fil" }, { tool: "write_*" }] }).unmatched([
      "write_file",
    ]),
  ).toEqual(["No tool matches 'write_fil' in your rules."]);
});

test("rules come before the mode, and asking before allowing", async () => {
  await enterWorkspace();
  const rules = {
    ask: [{ tool: "write_file", path: "src/**", why: "Look first." }],
    allow: [
      { tool: "write_file" },
      { tool: "run_command", starts: ["bun", "test"] },
      { tool: "git_push" },
    ],
  };
  const write = (path: string) => use("write_file", { path, content: "" });
  const manual = setUp(rules);
  expect(await manual.ask(write("a.txt"))).toBe("allowed");
  expect(await manual.ask(command("bun test"))).toBe("allowed");
  expect(await manual.ask(use("git_push"))).toBe("allowed");
  expect(await manual.ask(command("bun run x"))).toContain("this exact");
  // The answer was "always", but a rule that asks does so every time.
  const edits = setUp(rules, "edits");
  for (const _ of [1, 2])
    expect(await edits.ask(write("src/a.ts"))).toBe(
      "asked: Reason. Asked because of your rules (write_file, path src/**): Look first. [every time]",
    );
  // While planning, nothing changes.
  const plan = setUp(rules, "plan");
  expect(await plan.ask(write("a.txt"))).toContain("plan mode is on");
  expect(await plan.ask(command("bun test"))).toBe("allowed");
});

test("what only the user can approve has to be named in a rule", async () => {
  const everything = setUp({ allow: [{ tool: "*" }] });
  expect(await everything.ask(command("ls"))).toBe("allowed");
  for (const each of [
    use("git_push"),
    use("remember", { fact: "x" }),
    use("read_file", { path: ".env" }),
    use("create_media", { kind: "video", path: "a.mp4" }),
    command("curl http://localhost:80", { localhost: true }),
    command("ls; rm x"),
  ])
    expect(await everything.ask(each)).toStartWith("asked");
  const { ask } = setUp({
    allow: [{ tool: "run_command", starts: ["curl"], localhost: true }],
  });
  expect(await ask(command("curl http://localhost", { localhost: true }))).toBe(
    "allowed",
  );
  expect(await ask(command("curl http://localhost"))).toStartWith("asked");
});

test("after text from outside, auto mode leaves what sends data to the user", async () => {
  const page = use("fetch_url", { url: "https://a.com/x" });
  const outside = new OutsideText();
  const { ask } = setUp(
    { allow: [{ tool: "fetch_url", site: "bun.com" }] },
    "auto",
    outside,
  );
  expect(await ask(page)).toBe("judged, allowed");
  outside.add(page);
  expect(await ask(page)).toContain("text from outside");
  // The user has just said yes to this site for good.
  expect(await ask(page)).toBe("allowed");
  expect(await ask(use("mail__send"))).toStartWith("asked");
  expect(await ask(use("fetch_url", { url: "https://bun.com/a" }))).toBe(
    "allowed",
  );
  // Commands have no network.
  expect(await ask(command("bun test"))).toBe("judged, allowed");
});

test("text from outside is also found in a conversation that goes on", () => {
  const steers = (...calls: ToolUseBlock[]) => {
    const messages: Message[] = [
      { role: "user", content: "fetch_url" },
      { role: "assistant", content: calls },
    ];
    return new OutsideText(messages).couldSteer(use("web_search"));
  };
  expect(steers(use("read_file"), command("ls"))).toBe(false);
  expect(steers(use("web_search"))).toBe(true);
  expect(steers(use("a__b"))).toBe(true);
  expect(steers(use("delegate"))).toBe(true);
  expect(steers(command("curl x", { localhost: true }))).toBe(true);
});

test("a project can only make the rules stricter", async () => {
  await enterWorkspace();
  const own = "own.json";
  const project = "project.json";
  expect(await loadRules(own, project)).toEqual({
    rules: new Rules(),
    problems: [],
  });

  await Bun.write(own, `{ "allow": [{ "tool": "run_command" }] }`);
  await Bun.write(
    project,
    `{ "deny": [{ "tool": "git_push" }], "allow": [{ "tool": "remember" }] }`,
  );
  const { rules, problems } = await loadRules(own, project);
  expect(problems.join()).toContain('The "allow" rules in project.json are');
  expect(await rules.find("allow", use("remember"))).toBeUndefined();
  expect(await rules.find("allow", command("ls"))).toBeDefined();
  expect(await rules.find("deny", use("git_push"))).toMatchObject({
    source: "the project's rules",
  });

  // What was forbidden is not known, so nothing runs without the user.
  await Bun.write(project, `{ "deny": [`);
  const broken = await loadRules(own, project);
  expect(broken.problems.join()).toContain("Could not read project.json");
  expect(await broken.rules.find("ask", use("read_file"))).toBeDefined();
  await Bun.write(own, `{ "deny": [{}] }`);
  expect(loadRules(own, project)).rejects.toThrow("Could not read own.json");
});

test("agents cannot change a project's rules", async () => {
  await enterWorkspace();
  const file = ".agents/permissions.json";
  await Bun.write(file, `{ "deny": [] }`);
  expect(
    executeTool("write_file", { path: file, content: "{}" }, 1_000),
  ).rejects.toThrow("settings cannot be changed");
  await executeTool("run_command", { command: `echo x > ${file}` }, 10_000);
  await executeTool("run_command", { command: `rm -f ${file}` }, 10_000);
  expect(await readFile(file, "utf8")).toBe(`{ "deny": [] }`);
});

test("rules hold for the agent and its helpers, and each decision is logged", async () => {
  const root = await enterWorkspace();
  await Bun.write("notes.txt", "private notes");
  const permissions = new Permissions(
    rulesOf({
      deny: [{ tool: "write_file", path: "migrations/**", why: "Generated." }],
      ask: [{ tool: "read_file", path: "notes.txt" }],
    }),
  );
  permissions.mode = "edits";
  const write = { path: "migrations/a.sql", content: "x" };
  using model = startModel((request) => {
    const last = lastMessage(request);
    if (last.includes("tool_result"))
      return request.messages.length < 4
        ? call("read_file", { path: "notes.txt" })
        : answer("Done.");
    return last.includes("the helper's task")
      ? call("write_file", write)
      : call("delegate", {
          agent: "coding",
          task: "the helper's task",
          full_access: true,
        });
  });
  using setup = startTestWork(model.url, { permissions });
  await replyTo("Go on", setup.work);

  expect(await Bun.file("migrations/a.sql").exists()).toBe(false);
  const refused = model.requests
    .map(lastMessage)
    .find((text) => text.includes("forbidden by your rules"));
  expect(refused).toContain("path migrations/**): Generated.");
  expect(refused).toContain("Do not try to get the same in another way");
  // Reading an ordinary file needs no approval without the rule.
  expect(setup.approvals).toContain("read_file, for the user");
  expect(setup.approvals).toContain("read_file, for coding");
  expect(lastMessage(model.requests.at(-1)!)).toContain("private notes");

  await flushLogs();
  const log = (await Bun.file(join(root, "test.log")).text())
    .split("\n")
    .filter((line) => line.includes("permission.decided"))
    .map((line) => JSON.parse(line));
  expect(log).toContainEqual(
    expect.objectContaining({
      tool: "write_file",
      agent: "coding",
      allowed: false,
      by: "rule: write_file, path migrations/**",
    }),
  );
  expect(log).toContainEqual(
    expect.objectContaining({ tool: "read_file", allowed: true, by: "user" }),
  );
});

test("another model can be the judge, and a local one is not by itself", () => {
  const gateway = { AUTH_TOKEN: "t", BASE_URL: "https://gateway.test" };
  const alone = loadConfig({ ...gateway, AI_MODEL: "some-model" });
  expect(judgeOf(alone)).toBe(alone);
  const local = { AI_MODEL: "ollama:tiny" };
  expect(judgeOf(loadConfig(local))).toBeUndefined();
  expect(
    judgeOf(loadConfig({ ...local, JUDGE_MODEL: "ollama:big" })),
  ).toMatchObject({ provider: "ollama", model: "big", judge: undefined });
  expect(() => loadConfig({ ...local, JUDGE_MODEL: "nobody:x" })).toThrow(
    "JUDGE_MODEL cannot be used: Unknown provider 'nobody'",
  );
});

test("/permissions shows the rules, or how to write them", () => {
  const { permissions } = setUp({
    deny: [{ tool: "run_command", starts: ["git", "push"] }],
  });
  expect(permissions.command("/permissions")).toContain(
    'deny  run_command, starts with "git push" (your rules)',
  );
  expect(new Permissions().command("/permissions")).toContain(
    "There are no rules.",
  );
});
