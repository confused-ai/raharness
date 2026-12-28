import { afterEach, beforeEach, expect, test } from "bun:test";
import { exists, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { BUILT_IN_AGENTS } from "../src/agents/built-in";
import { delegateTool } from "../src/agents/delegate";
import { AgentChoice } from "../src/cli/agent-choice";
import { Permissions } from "../src/cli/permissions";
import { replyTo } from "../src/cli/reply";
import { Session } from "../src/cli/session";
import { isUndo, undoLastMessage } from "../src/cli/undo";
import type { Approval } from "../src/cli/view";
import { finishWork, startWork } from "../src/cli/work";
import { PluginHost } from "../src/plugins/host";
import { SkillSet } from "../src/skills/skill-set";
import { FileHistory, KEEP_VERSIONS_MS } from "../src/storage/file-history";
import { SessionStore } from "../src/storage/session-store";
import { builtInTools } from "../src/tools";
import {
  enterWorkspace,
  mainFile,
  silentView,
  startModel,
  stop,
  textBlock,
  toolBlock,
} from "./support";

type Step = [tool: string, input: Record<string, unknown>] | string;

const ENV = ["AI_MODEL", "BASE_URL", "AUTH_TOKEN"];
const envBefore = Object.fromEntries(ENV.map((name) => [name, Bun.env[name]]));

let workspace: string;
/** Outside the workspace, for what the harness keeps in the user folder. */
let outside: string;
const inUse: Disposable[] = [];

beforeEach(async () => {
  outside = await mkdtemp(join(tmpdir(), "harness-undo-"));
  workspace = await enterWorkspace();
  await Bun.write(".gitignore", "local.txt\n");
});
afterEach(() => {
  for (const used of inUse.splice(0)) used[Symbol.dispose]();
  for (const name of ENV)
    if (envBefore[name] === undefined) delete Bun.env[name];
    else Bun.env[name] = envBefore[name];
});

/** A harness whose model does the given steps; each text ends an answer. */
function startHarness(steps: Step[] = [], { approves = true } = {}) {
  const model = startModel(
    steps.map((step) =>
      typeof step === "string"
        ? [textBlock(step) + stop("end_turn")]
        : [toolBlock(...step) + stop("tool_use")],
    ),
  );
  Object.assign(Bun.env, {
    AI_MODEL: "some-model",
    BASE_URL: model.url,
    AUTH_TOKEN: "test-token",
  });
  const store = new SessionStore(join(outside, "history"));
  inUse.push(model, { [Symbol.dispose]: () => store.close() });
  const shown: string[] = [];
  const questions: { title: string; choices: string[] }[] = [];
  /** What the user picks next, by the start of the choice. */
  const picks: string[] = [];
  const view = Object.assign(silentView(), {
    approve: async (): Promise<Approval> =>
      approves
        ? { approved: true, always: false }
        : { approved: false, feedback: "" },
    note: (text: string) => void shown.push(text),
    problem: (text: string) => void shown.push(text),
    choose: async (title: string, choices: string[]) => {
      questions.push({ title, choices });
      const pick = picks.shift();
      if (pick === undefined) return undefined;
      const choice = choices.findIndex((text) => text.startsWith(pick));
      return { choice: choice < 0 ? choices.length - 1 : choice, text: "" };
    },
  });
  const session = new Session(store, (text) => void shown.push(text));
  let history: Promise<FileHistory> | undefined;
  const openHistory = () =>
    (history ??= FileHistory.open(workspace, join(outside, "files")));
  const agents = new Map(BUILT_IN_AGENTS.map((agent) => [agent.name, agent]));
  const choice = new AgentChoice(
    agents,
    [...builtInTools, delegateTool(agents)],
    () => undefined,
  );
  const signal = new AbortController().signal;
  const begin = () =>
    startWork(
      choice,
      session,
      view,
      new Permissions(),
      new PluginHost(),
      new SkillSet(),
      openHistory,
      signal,
    );
  return {
    session,
    store,
    shown,
    questions,
    model,
    begin,
    send: async (text: string) => {
      const work = begin();
      session.typed.push(text);
      await replyTo(text, work);
      await finishWork(work);
    },
    undo: (...answers: string[]) => {
      picks.push(...answers);
      return undoLastMessage(session, openHistory, view, signal);
    },
  };
}

const command = (text: string): Step => [
  "run_command",
  { command: text, description: "Do it" },
];
const write = (path: string, content: string): Step => [
  "write_file",
  { path, content },
];
const content = (path: string) => Bun.file(path).text();

test("takes back a message with every change it made to files", async () => {
  await Bun.write("a.txt", "one\n");
  await Bun.write("gone.txt", "still needed\n");
  const harness = startHarness([
    "Hello.",
    ["read_file", { path: "a.txt" }],
    ["edit_file", { path: "a.txt", old_text: "one", new_text: "two" }],
    write("src/new.txt", "new\n"),
    command("rm gone.txt && chmod +x a.txt"),
    "Done.",
  ]);
  await harness.send("hi");
  const earlier = harness.session.conversation.messages;
  await harness.send("change things");
  expect(await content("a.txt")).toBe("two\n");
  expect(await exists("gone.txt")).toBe(false);

  await harness.undo("Yes");
  expect(harness.questions[0].title).toContain("bring back gone.txt");
  expect(harness.questions[0].title).toContain("restore a.txt");
  expect(harness.questions[0].title).toContain("delete src/new.txt");
  expect(await content("a.txt")).toBe("one\n");
  expect((await stat("a.txt")).mode & 0o111).toBe(0);
  expect(await content("gone.txt")).toBe("still needed\n");
  expect(await exists("src")).toBe(false);
  expect(harness.session.conversation.messages).toEqual(earlier);
  expect(harness.session.typed).toEqual(["hi"]);
  expect(harness.shown.at(-1)).toStartWith("Taken back: change things\n");
  expect(harness.shown.at(-1)).toContain("Not covered: ignored folders");

  // The one before changed no files, so there is nothing to ask.
  await harness.undo();
  expect(harness.questions).toHaveLength(1);
  expect(harness.session.conversation.messages).toEqual([]);
  await harness.undo();
  expect(harness.shown.at(-1)).toContain("no message to take back");
});

test("keeps everything unless the user agrees", async () => {
  await Bun.write("a.txt", "one\n");
  const harness = startHarness([write("b.txt", "b\n"), "Done."]);
  await harness.send("go");
  const { messages } = harness.session.conversation;
  await harness.undo("No");
  await harness.undo();
  expect(harness.questions).toHaveLength(2);
  expect(await content("b.txt")).toBe("b\n");
  expect(harness.session.conversation.messages).toEqual(messages);
});

test("never overwrites later changes without asking", async () => {
  const start = async () => {
    await Bun.write("mine.txt", "one\n");
    await Bun.write("its.txt", "one\n");
    const harness = startHarness([
      command("echo two > mine.txt; echo two > its.txt"),
      "Done.",
    ]);
    await harness.send("go");
    await Bun.write("mine.txt", "three, by the user\n");
    await Bun.write("other.txt", "by the user\n");
    return harness;
  };
  const first = await start();
  await first.undo("Yes, but leave");
  expect(first.questions[0].title).toContain(
    "restore mine.txt (changed again since)",
  );
  // Not a change of the answer, so not even mentioned.
  expect(first.questions[0].title).not.toContain("other.txt");
  expect(await content("mine.txt")).toBe("three, by the user\n");
  expect(await content("its.txt")).toBe("one\n");

  const second = await start();
  await second.undo("Yes, all");
  expect(await content("mine.txt")).toBe("one\n");
  expect(await content("other.txt")).toBe("by the user\n");
});

test("brings back an ignored file that a tool has overwritten", async () => {
  await Bun.write("local.txt", "settings of the user\n");
  const harness = startHarness([
    ["read_file", { path: "local.txt" }],
    write("local.txt", "overwritten\n"),
    "Done.",
  ]);
  await harness.send("go");
  expect(await content("local.txt")).toBe("overwritten\n");
  await harness.undo("Yes");
  expect(await content("local.txt")).toBe("settings of the user\n");
});

test("names the secret files that it cannot bring back", async () => {
  await Bun.write("a.txt", "one\n");
  const harness = startHarness([command("echo two > a.txt"), "Done."]);
  await Bun.write(".env", "KEY=1\n");
  const work = harness.begin();
  const answered = replyTo("go", work);
  await answered;
  // As if a command had done it, which the sandbox does not allow.
  await Bun.write(".env", "KEY=changed\n");
  await finishWork(work);
  await harness.undo("Yes");
  expect(await content(".env")).toBe("KEY=changed\n");
  expect(harness.shown.at(-1)).toMatch(/no versions of secret.*:\n {2}\.env/);
});

test("undoes what a helper changed, together with the message", async () => {
  const harness = startHarness([
    ["delegate", { agent: "general", task: "write", full_access: true }],
    write("by-helper.txt", "x\n"),
    "Written.",
    "All done.",
  ]);
  await harness.send("go");
  expect(await exists("by-helper.txt")).toBe(true);
  await harness.undo("Yes");
  expect(await exists("by-helper.txt")).toBe(false);
});

test("goes on after a restart, and the saved conversation stays valid", async () => {
  await Bun.write("a.txt", "one\n");
  const before = startHarness([
    command("echo two > a.txt"),
    "First done.",
    command("echo three > a.txt"),
    "Second done.",
  ]);
  await before.send("first");
  await before.send("second");
  before.store.close();
  inUse.length = 0;

  const after = startHarness(["Something else."]);
  after.session.command("/resume");
  await after.undo("Yes");
  expect(await content("a.txt")).toBe("two\n");
  await after.send("another");
  const { messages } = after.session.conversation;
  expect(messages.map(({ role }) => role).join()).toBe(
    "user,assistant,user,assistant,user,assistant",
  );

  const last = startHarness();
  last.session.command("/resume");
  expect(last.session.conversation.messages).toEqual(messages);
  await last.undo();
  await last.undo("Yes");
  expect(await content("a.txt")).toBe("one\n");

  // Nothing is left of it, so it is not offered any more.
  const empty = startHarness();
  expect(empty.session.command("/sessions")).toContain("No saved");
});

test("undoes an answer during which the harness was stopped", async () => {
  await Bun.write("a.txt", "one\n");
  const before = startHarness([command("echo two > a.txt"), "Done."]);
  // As after a crash: `finishWork` never ran.
  await replyTo("go", before.begin());

  const after = startHarness();
  after.session.command("/resume");
  await after.undo("Yes");
  expect(after.questions[0].title).toContain("It is not known which changes");
  expect(await content("a.txt")).toBe("one\n");
  expect(after.session.conversation.messages).toEqual([]);
});

test("a declined call changes nothing, so there is nothing to restore", async () => {
  const harness = startHarness([write("b.txt", "b\n"), "Fine."], {
    approves: false,
  });
  await harness.send("go");
  expect(harness.session.lastUndoPoint).toMatchObject({ messageCount: 0 });
  expect(harness.session.lastUndoPoint?.before).toBeUndefined();
});

test("says so when the files cannot be brought back", async () => {
  const harness = startHarness([write("b.txt", "b\n"), "Done."]);
  await harness.send("go");
  const point = harness.session.lastUndoPoint!;
  harness.session.addUndoPoint({
    ...point,
    ts: point.ts - KEEP_VERSIONS_MS - 1,
  });
  await harness.undo("Yes");
  expect(harness.questions[0].title).toContain("no longer kept");
  expect(await content("b.txt")).toBe("b\n");
  expect(harness.session.conversation.messages).toEqual([]);

  // Without versions at all, as in the home folder.
  workspace = homedir();
  const other = startHarness([write("c.txt", "c\n"), "Done."]);
  await other.send("go");
  expect(other.shown.at(-1)).toContain("/undo cannot bring back files here");
  await other.undo("Yes");
  expect(other.questions[0].title).toContain("not in your home folder");
  expect(other.shown.at(-1)).toContain("The files stay as they are.");
});

test("only the exact command undoes", () => {
  expect(isUndo("/undo")).toBe(true);
  expect(isUndo("/UNDO")).toBe(true);
  expect(isUndo("/undo the last line")).toBe(false);
});

test("works from the command line", async () => {
  await Bun.write("a.txt", "one\n");
  const { model } = startHarness([command("echo two > a.txt"), "Changed it."]);
  const home = join(outside, "home");
  await mkdir(home);
  const cli = Bun.spawn([process.execPath, mainFile], {
    cwd: workspace,
    stdin: new Blob(["change it\ny\n/undo\n1\n/undo\n/exit\n"]),
    stdout: "pipe",
    stderr: "pipe",
    env: {
      PATH: Bun.env.PATH,
      HOME: home,
      AI_MODEL: "some-model",
      BASE_URL: model.url,
      AUTH_TOKEN: "test-token",
      LOG_FILE: join(outside, "cli.log"),
    },
  });
  const output = await new Response(cli.stdout).text();
  expect(output).toContain("Changed it.");
  expect(output).toContain("Taken back: change it");
  expect(output).toContain("There is no message to take back");
  expect(await content("a.txt")).toBe("one\n");
  await rm(outside, { recursive: true });
});
