/** The record of what was allowed and refused, and /decisions, which shows it. */
import {
  afterEach,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { summarizeCall, decisionsCommand } from "../src/cli/decisions-command";
import { Permissions, type DecidedCall } from "../src/cli/permissions";
import { pluginHooks } from "../src/cli/work";
import { settingsPaths, isWithin } from "../src/paths";
import { PluginHost } from "../src/plugins/host";
import {
  DecisionStore,
  type Decision,
  type DecisionQuery,
} from "../src/storage/decision-store";
import type { ToolUseBlock } from "../src/types";
import {
  answer,
  call,
  cliEnv,
  enterWorkspace,
  mainFile,
  startCli,
  startModel,
  startTestWork,
} from "./support";

setDefaultTimeout(30_000);

const DAY_MS = 24 * 60 * 60 * 1_000;

let workspace: string;
let file: string;
beforeEach(async () => {
  workspace = await enterWorkspace();
  file = join(workspace, ".raharness", "raharness-decisions.db");
});
afterEach(() => process.chdir(import.meta.dir));

const decision = (more: Partial<Decision> = {}): Decision => ({
  folder: "/work",
  conversation: "one",
  requestId: "r",
  agent: "general",
  tool: "run_command",
  summary: "bun test",
  allowed: true,
  by: "user",
  ...more,
});
const toolCall = (name: string, input: unknown): ToolUseBlock => ({
  type: "tool_use",
  id: "1",
  name,
  input,
});

/** What the harness itself has saved. */
function saved(query: DecisionQuery = { limit: 100 }) {
  const store = new DecisionStore(file);
  try {
    return store.list(query);
  } finally {
    store.close();
  }
}

test("keeps decisions for 400 days, the latest first", () => {
  let now = Date.UTC(2026, 0, 1);
  const first = new DecisionStore(file, () => now);
  first.add(decision({ summary: "old" }));
  now += 399 * DAY_MS;
  first.add(decision({ summary: "new", allowed: false }));
  first.add(decision({ summary: "elsewhere", folder: "/other" }));
  first.close();

  const second = new DecisionStore(file, () => now);
  const texts = (query: DecisionQuery) =>
    second.list(query).map(({ summary }) => summary);
  expect(texts({ limit: 9 })).toEqual(["elsewhere", "new", "old"]);
  expect(texts({ limit: 1 })).toEqual(["elsewhere"]);
  expect(texts({ folder: "/work", limit: 9 })).toEqual(["new", "old"]);
  expect(texts({ refused: true, limit: 9 })).toEqual(["new"]);
  second.close();

  now += 2 * DAY_MS;
  const third = new DecisionStore(file, () => now);
  expect(third.list({ limit: 9 })).toHaveLength(2);
  third.close();
});

test("only the user's account can read the file, and no tool can change it", async () => {
  new DecisionStore(file).close();
  expect((await stat(file)).mode & 0o077).toBe(0);
  const { decisionsFile, defaultLogFile } = await import("../src/paths");
  const folders = await settingsPaths();
  for (const path of [decisionsFile(), defaultLogFile()])
    expect(folders.some((folder) => isWithin(folder, path))).toBe(true);
});

test("a failure to save is told once, and work goes on", () => {
  const problems: string[] = [];
  const store = new DecisionStore(file, Date.now, (problem) =>
    problems.push(problem),
  );
  const other = new Database(file);
  other.exec("DROP TABLE decisions");
  other.close();
  store.add(decision());
  store.add(decision());
  expect(problems).toEqual([expect.stringContaining("/decisions")]);
  store.close();
});

test("what a deleted conversation was about is deleted here too", () => {
  let now = Date.UTC(2026, 0, 1);
  const store = new DecisionStore(file, () => now);
  store.add(decision({ conversation: "one" }));
  store.add(decision({ conversation: "two" }));
  store.forgetCalls("one");
  const summaries = () => store.list({ limit: 9 }).map((each) => each.summary);
  expect(summaries()).toEqual(["bun test", ""]);
  now += 31 * DAY_MS;
  store.forgetCallsOlderThan(31);
  expect(summaries()).toEqual(["bun test", ""]);
  store.forgetCallsOlderThan(30);
  expect(summaries()).toEqual(["", ""]);
  store.close();
});

test("a call becomes one line that shows what matters and no secrets", () => {
  const command = toolCall("run_command", {
    command: "npm  install\nleft-pad",
    sites: ["registry.npmjs.org"],
  });
  expect(summarizeCall(command)).toBe(
    'sites: ["registry.npmjs.org"], npm install left-pad',
  );
  const write = toolCall("write_file", {
    content: "private ".repeat(100),
    path: "a.txt",
  });
  expect(summarizeCall(write)).toBe("path: a.txt, content: …");
  // A cut in the middle of a secret must not make it unrecognizable.
  const key = `ghp_${"a".repeat(36)}`;
  for (const before of [0, 150, 170, 190]) {
    const text = `echo ${"x".repeat(before)} ${key}`;
    const line = summarizeCall(toolCall("run_command", { command: text }));
    expect(line).not.toContain("ghp_a");
    expect(line.length).toBeLessThanOrEqual(200);
  }
  expect(summarizeCall(toolCall("odd", "text"))).toBe("");
});

test("/decisions shows who decided, and refuses what it does not know", () => {
  const store = new DecisionStore(file);
  const show = (input: string) => decisionsCommand(input, store, "/work");
  expect(show("/decisions")).toBe("Nothing was decided yet.");
  store.add(decision());
  store.add(decision({ allowed: false, by: "nobody", summary: "git push" }));
  store.add(decision({ folder: "/other", summary: "ls", by: "manual mode" }));
  expect(show("/decisions")).toMatch(
    /allowed {2}run_command {2}bun test\n {3}by: you\. [^]*REFUSED {2}run_command {2}git push\n {3}by: nobody was there/,
  );
  expect(show("/decisions")).not.toContain("manual mode");
  expect(show("/decisions refused")).not.toContain("bun test");
  expect(show("/decisions all")).toContain("in /other");
  expect(show("/decisions all refused")).toContain("git push");
  expect(show("/decisions yesterday")).toContain("Use /decisions");
  expect(show("/other")).toBeUndefined();
  for (let count = 0; count < 31; count++) store.add(decision());
  expect(show("/decisions")).toContain("Only the latest 30");
  store.close();
  expect(decisionsCommand("/decisions", undefined, "/work")).toContain(
    "not saved",
  );
});

test("a call that a plugin blocks is recorded with its name", async () => {
  const permissions = new Permissions();
  const seen: DecidedCall[] = [];
  permissions.record = (each) => void seen.push(each);
  const plugins = new PluginHost();
  plugins.check = async () => ({ blocked: "no", plugin: "rules" });
  using setup = startTestWork("http://localhost:1", { permissions, plugins });
  const { blockTool } = pluginHooks(setup.work, "coding", "r1");
  expect(await blockTool(toolCall("write_file", { path: "a" }))).toBe("no");
  expect(seen).toEqual([
    expect.objectContaining({
      agent: "coding",
      allowed: false,
      by: "plugin: rules",
    }),
  ]);
});

test("the harness records what the user allows; /delete takes the details away", async () => {
  using model = startModel([
    call("write_file", { path: "a.txt", content: "x" }),
    answer("Done."),
  ]);
  const { cli, output } = startCli(
    model.url,
    workspace,
    ["write it", "/decisions", "/exit"],
    [],
    { LOG_FILE: "" },
  );
  expect(await output).toMatch(
    /allowed {2}write_file {2}path: a\.txt, content: x\n {3}by: you/,
  );
  expect(await cli.exited).toBe(0);
  expect(saved()).toEqual([
    expect.objectContaining({ folder: workspace, allowed: true, by: "user" }),
  ]);
  // Without LOG_FILE the log is not in the project, where a command could change it.
  const log = join(workspace, ".raharness", "logs", "harness.log");
  expect(await Bun.file(log).text()).toContain("permission.decided");
  expect(await Bun.file(join(workspace, "logs", "harness.log")).exists()).toBe(
    false,
  );

  const later = startCli(model.url, workspace, ["/delete 1", "/exit"]);
  expect(await later.output).toContain("Deleted:");
  expect(saved()).toEqual([expect.objectContaining({ summary: "" })]);
});

test("what is refused because nobody is there does not count as the user's answer", async () => {
  await mkdir("sub");
  using model = startModel([
    call("write_file", { path: "a.txt", content: "x" }),
    answer("I could not."),
  ]);
  const run = Bun.spawn([process.execPath, mainFile, "run", "write a"], {
    cwd: join(workspace, "sub"),
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    env: cliEnv(model.url, workspace),
  });
  expect(await run.exited).toBe(2);
  expect(saved({ refused: true, limit: 9 })).toEqual([
    expect.objectContaining({ tool: "write_file", by: "nobody" }),
  ]);
});
