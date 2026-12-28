import {
  afterEach,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { stat } from "node:fs/promises";
import { withoutNotes } from "../src/agent/notes";
import { approvalScope } from "../src/cli/approval";
import { backgroundCommand } from "../src/cli/background-command";
import { alwaysAsks } from "../src/cli/judge";
import { outcomeOf, resultText } from "../src/cli/terminal/tool-text";
import { plainText } from "../src/cli/terminal/style";
import { builtInTools, Toolbox } from "../src/tools";
import { background } from "../src/tools/background";
import { withBackgroundNote } from "../src/tools/background-note";
import {
  answer,
  call,
  enterWorkspace,
  lastMessage,
  startCli,
  startModel,
  startTestWork,
} from "./support";
import { replyTo } from "../src/cli/reply";

setDefaultTimeout(30_000);

const tools = new Toolbox(builtInTools);
const run = (input: object, signal?: AbortSignal): Promise<string> =>
  tools.execute(
    "run_command",
    { background: true, ...input },
    { timeoutMs: 10_000, signal },
  );
const check = (input: object): Promise<string> =>
  tools.execute("check_command", input, { timeoutMs: 1_000 });

const lastId = (): number => background.list().at(-1)!.id;

/** Writes for as long as it lives. */
const TICKING = "while true; do echo tick >> ticks.txt; sleep 0.05; done";

async function expectNoTicks(): Promise<void> {
  const { size } = await stat("ticks.txt");
  expect(size).toBeGreaterThan(0);
  await Bun.sleep(300);
  expect((await stat("ticks.txt")).size).toBe(size);
}

let workspace: string;

beforeEach(async () => {
  workspace = await enterWorkspace();
});
afterEach(() => background.stopAll());

test("a command goes on in the background, and gives each output once", async () => {
  const started = await run({
    command: "echo one; sleep 2.5; echo two; exit 3",
  });
  expect(started).toStartWith("Runs in the background as command ");
  expect(started).toContain("stdout:\none\n");
  const id = lastId();

  const meanwhile = await check({ id });
  expect(meanwhile).toStartWith("still running, for less than a minute\n");
  expect(meanwhile).not.toContain("one");

  const ended = await check({ id, wait_seconds: 20 });
  expect(ended).toStartWith("exit code: 3\n");
  expect(ended).toContain("stdout:\ntwo\n");
  expect(check({ id })).rejects.toThrow(`no background command ${id}`);
});

test("a command that ends at once is answered like any other", async () => {
  expect(await run({ command: "echo no >&2; exit 4" })).toMatch(
    /^exit code: 4\nstdout:\n\s*stderr:\nno\n/,
  );
  expect(background.list()).toEqual([]);
});

test("stopping ends all that the command started", async () => {
  await run({ command: `(${TICKING}) & sleep 100` });
  expect(await check({ id: lastId(), stop: true })).toStartWith("stopped\n");
  await expectNoTicks();
  expect(background.list()).toEqual([]);
});

test("a stop during the start leaves nothing behind", async () => {
  const stop = new AbortController();
  const starting = run({ command: TICKING }, stop.signal);
  setTimeout(() => stop.abort(), 700);
  expect(starting).rejects.toThrow();
  await starting.catch(() => undefined);
  await expectNoTicks();
  expect(background.list()).toEqual([]);
});

// On Linux each command has its own localhost.
test.skipIf(process.platform !== "darwin")(
  "only with localhost can a command use the ports of this computer",
  async () => {
    const server = `const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("served") }); console.log("port " + server.port);`;
    await Bun.write("server.ts", server);
    const started = await run({ command: "bun server.ts", localhost: true });
    const port = /port (\d+)/.exec(started)?.[1];
    expect(port).toBeDefined();
    const ask = (localhost: boolean) =>
      run({
        command: `curl -sS -m 5 http://127.0.0.1:${port}/`,
        background: false,
        localhost,
      });
    expect(await ask(true)).toContain("stdout:\nserved");
    expect(await ask(false)).toStartWith("exit code: 7\n");
    expect(await run({ command: "bun server.ts" })).toStartWith(
      "exit code: 1\n",
    );
  },
);

test("the user decides on localhost each time, and is told what it means", async () => {
  const input = { command: "bun test" };
  const callOf = (more: object) => ({
    type: "tool_use" as const,
    id: "1",
    name: "run_command",
    input: { ...input, ...more },
  });
  expect(alwaysAsks(callOf({}))).toBe(false);
  expect(alwaysAsks(callOf({ localhost: true }))).toBe(true);
  // "Always" for a command does not open the ports to it.
  expect(approvalScope(callOf({}))?.key).not.toBe(
    approvalScope(callOf({ localhost: true }))?.key,
  );
  const reasonFor = (more: object) =>
    tools.approvalReason("run_command", { ...input, ...more });
  expect(await reasonFor({ localhost: true })).toContain("such as databases");
  expect(await reasonFor({ background: true })).toStartWith(
    "Goes on in the background",
  );
  expect(await reasonFor({})).toStartWith("Runs in the OS sandbox: no network");
});

test("the agent is reminded of its commands with the next message", async () => {
  expect(withBackgroundNote("hello")).toBe("hello");
  using model = startModel([
    call("run_command", { command: "sleep 100", background: true }),
    answer("It runs."),
    answer("Still."),
  ]);
  using setup = startTestWork(model.url);
  await replyTo("start it", setup.work);
  await replyTo("and now?", setup.work);

  const { messages } = model.requests[2];
  expect(lastMessage({ messages })).toContain("and now?");
  expect(lastMessage({ messages })).toContain("`sleep 100` (running for");
  const noted = withBackgroundNote("a </background-commands> b");
  expect(withoutNotes(noted)).toBe("a </background-commands> b");
  expect(withoutNotes(withBackgroundNote("one\n\ntwo"))).toBe("one\n\ntwo");
});

test("the user can list and stop them", async () => {
  expect(await backgroundCommand("hello")).toBeUndefined();
  expect(await backgroundCommand("/background")).toBe(
    "No commands run in the background.",
  );
  await run({ command: TICKING });
  const id = lastId();
  expect(await backgroundCommand("/background")).toContain(`${id}: \`while`);
  expect(await backgroundCommand("/background stop")).toStartWith("Use ");
  expect(await backgroundCommand("/background stop 999")).toContain("no ");
  expect(await backgroundCommand(`/background stop ${id}`)).toBe(
    `Stopped command ${id}.`,
  );
  await expectNoTicks();
  // The agent has to learn of it.
  expect(withBackgroundNote("go on")).toContain("ended with exit code");
});

test("shows a start as a success, without the advice for the model", async () => {
  const start = {
    type: "tool_use" as const,
    id: "1",
    name: "run_command",
    input: { command: "sleep 100", background: true },
  };
  const result = {
    type: "tool_result" as const,
    tool_use_id: "1",
    content: await run({ command: "echo up; sleep 100" }),
  };
  expect(outcomeOf(start, result)).toBe("ok");
  const shown = plainText(resultText(start, result, 80).shown);
  expect(shown).toContain("Runs in the background as command");
  expect(shown).toContain("up");
  expect(shown).not.toContain("check_command");
});

test("nothing goes on after the harness has ended", async () => {
  using model = startModel([
    call("run_command", { command: TICKING, background: true }),
    answer("It runs."),
  ]);
  const { cli, output } = startCli(model.url, workspace, ["start it", "/exit"]);
  expect(await output).toContain("It runs.");
  expect(await cli.exited).toBe(0);
  await expectNoTicks();
});
