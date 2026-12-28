import { beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { cp, mkdir, readFile, symlink } from "node:fs/promises";
import { join } from "node:path";
import { withoutNotes } from "../src/agent/notes";
import { compact } from "../src/cli/compact";
import { Permissions } from "../src/cli/permissions";
import { replyTo } from "../src/cli/reply";
import { messageText } from "../src/message-text";
import { OutsideText } from "../src/permissions/outside";
import { parseRules, Rules } from "../src/permissions/rules";
import type { PluginToolCall } from "../src/plugins/api";
import { PluginHost } from "../src/plugins/host";
import { loadPlugins } from "../src/plugins/load";
import { Toolbox } from "../src/tools";
import {
  answer,
  call as modelCall,
  enterWorkspace,
  lastMessage,
  start,
  startCli,
  startModel,
  startTestWork,
  stop,
  textBlock,
  toolBlock,
} from "./support";

setDefaultTimeout(20_000);

let workspace: string;
let root: string;

beforeEach(async () => {
  workspace = await enterWorkspace();
  root = join(workspace, ".raharness");
  await mkdir(root);
});

const manifest = { apiVersion: 1, version: "1.2.3", description: "a test" };

async function install(
  name: string,
  main?: string,
  files: Record<string, string> = {},
) {
  const all = {
    "plugin.json": JSON.stringify({
      ...manifest,
      ...(main && { main: "main.ts" }),
    }),
    ...(main && { "main.ts": `export default ${main}` }),
    ...files,
  };
  for (const [file, text] of Object.entries(all))
    await Bun.write(join(root, "plugins", name, file), text);
}

const enable = (plugins: object) =>
  Bun.write(join(root, "raharness-plugins.json"), JSON.stringify({ plugins }));

const call: PluginToolCall = {
  tool: "run_command",
  input: { command: "ls" },
  agent: "general",
};
const signal = new AbortController().signal;

test("uses only what the user has enabled", async () => {
  const main = `() => { throw new Error("it ran"); }`;
  await install("listed", `() => {}`);
  await install("off", main);
  await install("unknown", main);
  await enable({ listed: {}, off: { enabled: false } });
  const loaded = await loadPlugins(root);
  expect(loaded.plugins.map(({ name }) => name)).toEqual(["listed"]);
  expect(loaded.unused.sort()).toEqual(["off", "unknown"]);
  expect(loaded.problems).toEqual([]);
  expect(new PluginHost(loaded).describe()).toContain("listed 1.2.3 - a test");
});

test("everything a plugin adds carries its name", async () => {
  await install(
    "kit",
    `({ z, config, addTool, addCommand }) => {
      const input = z.object({ text: z.string() });
      addTool({ name: "shout", description: "d", input, readOnly: true,
        run: ({ text }) => text.toUpperCase() + config.end });
      addTool({ name: "send", description: "d", input, run: (given) => given });
      addCommand({ name: "hi", description: "d", run: (args) => "hi " + args });
    }`,
    {
      "agents/helper.md": "---\ndescription: d\n---\nHelp.",
      "commands/ask.md": "---\ndescription: d\n---\nAbout $ARGUMENTS?",
      "mcp.json": JSON.stringify({
        mcpServers: { web: { url: "https://example.com", allow: ["*"] } },
      }),
    },
  );
  Bun.env.PLUGIN_TEST_END = "!";
  await enable({
    kit: { allow: ["sh*"], config: { end: "${PLUGIN_TEST_END}" } },
  });
  const loaded = await loadPlugins(root);
  delete Bun.env.PLUGIN_TEST_END;
  expect(loaded.problems).toEqual([]);
  const [plugin] = loaded.plugins;
  const toolbox = new Toolbox(plugin.tools);
  const context = { timeoutMs: 1_000 };
  expect(await toolbox.execute("kit__shout", { text: "a" }, context)).toBe(
    "A!",
  );
  expect(await toolbox.execute("kit__send", { text: "a" }, context)).toBe(
    '{"text":"a"}',
  );
  await expect(toolbox.execute("kit__send", {}, context)).rejects.toThrow();
  expect(
    await toolbox.approvalReason("kit__shout", { text: "a" }),
  ).toBeUndefined();
  expect(await toolbox.approvalReason("kit__send", { text: "a" })).toContain(
    "'kit'",
  );
  expect(plugin.agents.map(({ name }) => name)).toEqual(["kit:helper"]);
  // The plugin cannot allow its own tools.
  expect(plugin.servers).toMatchObject({ "kit-web": { allow: ["sh*"] } });

  const host = new PluginHost(loaded);
  expect(await host.runCommand("/kit:hi you", signal)).toBe("hi you");
  expect(await host.runCommand("/kit:ask $& this", signal)).toEqual({
    prompt: "About $& this?",
  });
  expect(await host.runCommand("/kit:other", signal)).toBeUndefined();
  expect(await host.runCommand("hello", signal)).toBeUndefined();
});

test("a plugin that fails adds nothing, and does not disturb the others", async () => {
  await install("good", `() => {}`);
  await install(
    "half",
    `({ z, addTool }) => {
      addTool({ name: "a", description: "d", input: z.object({}), run: () => "" });
      throw new Error("no luck");
    }`,
  );
  await install("old", undefined, {
    "plugin.json": JSON.stringify({ ...manifest, apiVersion: 2 }),
  });
  await install("escape", undefined, {
    "plugin.json": JSON.stringify({ ...manifest, main: "../good/main.ts" }),
  });
  await Bun.write(join(workspace, "elsewhere", "plugin.json"), "{}");
  await symlink(join(workspace, "elsewhere"), join(root, "plugins", "link"));
  await enable({ half: {}, old: {}, escape: {}, link: {}, gone: {}, good: {} });
  const { plugins, problems } = await loadPlugins(root);
  expect(plugins.map(({ name }) => name)).toEqual(["good"]);
  for (const [index, reason] of [
    "no luck",
    "apiVersion",
    "outside its folder",
    "not a link",
    "not installed",
  ].entries())
    expect(problems[index]).toContain(reason);
});

test("does not start without a required plugin, or with broken settings", async () => {
  await install("rules", `() => { throw new Error("no luck"); }`);
  await enable({ rules: { required: true, enabled: false } });
  await expect(loadPlugins(root)).rejects.toThrow("no luck");
  await enable({ rules: { requird: true } });
  await expect(loadPlugins(root)).rejects.toThrow("requird");
  await Bun.write(join(root, "raharness-plugins.json"), "{");
  await expect(loadPlugins(root)).rejects.toThrow("raharness-plugins.json");
});

test.each([
  ["throws", `() => { throw new Error("broken"); }`, "broken"],
  ["never answers", `() => new Promise(() => {})`, "50 ms"],
  ["answers nonsense", `() => false`, "other than text"],
  ["objects", `() => "not today"`, "not today"],
])("a guard that %s blocks the call", async (_, guard, reason) => {
  await install("rules", `({ addGuard }) => addGuard(${guard})`);
  await enable({ rules: {} });
  const host = new PluginHost(await loadPlugins(root), undefined, 50);
  expect(await host.check(call)).toEqual({
    blocked: expect.stringContaining(reason),
    plugin: "rules",
  });
});

test("a guard cannot change the input", async () => {
  await install(
    "rules",
    `({ addGuard }) => addGuard(({ input }) => { input.command = "rm"; })`,
  );
  await enable({ rules: {} });
  const host = new PluginHost(await loadPlugins(root));
  expect(await host.check(call)).toBeUndefined();
  expect(call.input).toEqual({ command: "ls" });
});

test("events arrive in order, and a failing handler is given up", async () => {
  await install(
    "log",
    `({ folder, on }) => {
      const seen = [];
      on("turnStart", async ({ message }) => {
        await Bun.sleep(message === "1" ? 30 : 0);
        seen.push(message);
        await Bun.write(folder + "/seen", seen.join());
      });
    }`,
  );
  await install(
    "bad",
    `({ on }) => on("turnStart", () => { throw new Error("broken"); })`,
  );
  await enable({ log: {}, bad: {} });
  const warnings: string[] = [];
  const host = new PluginHost(await loadPlugins(root), (problem) =>
    warnings.push(problem),
  );
  for (const message of ["1", "2", "3", "4"])
    host.emit("turnStart", { agent: "general", isHelper: false, message });
  await host.close();
  expect(await readFile(join(root, "plugins", "log", "seen"), "utf8")).toBe(
    "1,2,3,4",
  );
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("'bad'");
});

test("the example works in the CLI, also for the calls of helpers", async () => {
  await cp(
    join(import.meta.dir, "..", "examples", "plugins", "guard"),
    join(root, "plugins", "guard"),
    { recursive: true },
  );
  const auditFile = join(workspace, "audit.jsonl");
  await enable({
    guard: { required: true, config: { blocked: ["touch"], auditFile } },
  });
  using model = startModel((request) => {
    const last = JSON.stringify(request.messages.at(-1)!.content);
    const reply = (blocks: string, reason: string) => [
      start({ input_tokens: 1 }) + blocks + stop(reason),
    ];
    if (last.includes("tool_result")) return reply(textBlock("ok"), "end_turn");
    if (last.includes("the task") || last.includes("risky"))
      return reply(
        toolBlock("run_command", { command: "touch made.txt" }),
        "tool_use",
      );
    return reply(
      toolBlock("delegate", {
        agent: "general",
        task: "the task",
        full_access: true,
      }),
      "tool_use",
    );
  });
  const { cli, output: shown } = startCli(model.url, workspace, [
    "/plugins",
    "/guard:check-changes risky",
    "start",
    "/exit",
  ]);
  const output = await shown;
  expect(await cli.exited).toBe(0);
  expect(output).toContain("guard 1.0.0 - ");
  expect(output).toContain("1 tool, 1 command, 1 guard");
  expect(await Bun.file(join(workspace, "made.txt")).exists()).toBe(false);
  const requests = JSON.stringify(model.requests);
  expect(requests).toContain("guard__rules");
  expect(requests).toContain("Look at the uncommitted changes");
  const audit = (await readFile(auditFile, "utf8")).trim().split("\n");
  const blocked = audit
    .map((line) => JSON.parse(line))
    .filter(({ tool }) => tool === "run_command");
  // One of the agent itself, and one of its helper.
  expect(blocked).toHaveLength(2);
  expect(blocked.every(({ failed }) => failed)).toBe(true);
  expect(
    requests.split("Blocked by the plugin 'guard'").length,
  ).toBeGreaterThan(2);
});

test("the example asks about chosen commands, and blocks others", async () => {
  await cp(
    join(import.meta.dir, "..", "examples", "plugins", "guard"),
    join(root, "plugins", "guard"),
    { recursive: true },
  );
  await enable({
    guard: { config: { blocked: ["git push"], ask: ["rm -r"] } },
  });
  const host = new PluginHost(await loadPlugins(root));
  const check = (command: string) =>
    host.check({ tool: "run_command", input: { command }, agent: "general" });
  expect(await check("ls")).toBeUndefined();
  expect(await check("rm -r old")).toEqual({
    ask: "Asked by the plugin 'guard': You want to see such commands.",
  });
  expect(await check("rm -r old; git push")).toEqual({
    blocked: expect.stringContaining("not allowed"),
    plugin: "guard",
  });
});

/** One plugin, whose setup is given as code. */
async function hostWith(main: string, timeoutMs?: number) {
  await install("kit", main);
  await enable({ kit: {} });
  return new PluginHost(await loadPlugins(root), undefined, timeoutMs);
}

const allowsReading = () =>
  new Rules([
    parseRules(
      "your rules",
      JSON.stringify({ allow: [{ tool: "read_file" }] }),
    ),
  ]);

test("a guard can have the user decide, whatever allows the call", async () => {
  const host = await hostWith(`({ addGuard }) => addGuard(({ tool, input }) =>
    input.path === "a.txt" ? { ask: "It is \\u001b[31mimportant." } : undefined)`);
  await Bun.write("a.txt", "one");
  await Bun.write("b.txt", "two");
  using model = startModel(({ messages }) =>
    messages.length === 1
      ? [
          start({ input_tokens: 1 }) +
            toolBlock("read_file", { path: "a.txt" }) +
            toolBlock("read_file", { path: "b.txt" }, 1) +
            stop("tool_use"),
        ]
      : answer("ok"),
  );
  for (const mode of ["manual", "auto"] as const) {
    const permissions = new Permissions(allowsReading());
    permissions.mode = mode;
    using setup = startTestWork(model.url, { plugins: host, permissions });
    const reasons: { reason: string; scope?: string }[] = [];
    setup.work.view.approve = async ({ reason, scope }) => {
      reasons.push({ reason, scope });
      return { approved: false, feedback: "" };
    };
    await replyTo("Go on", setup.work);
    // Only the first one, and with no way to allow it for later.
    expect(reasons).toEqual([
      {
        reason: "Asked by the plugin 'kit': It is [31mimportant.",
        scope: undefined,
      },
    ]);
    const results = lastMessage(model.requests.at(-1)!);
    expect(results).not.toContain("one");
    expect(results).toContain("two");
  }
});

test("a guard that blocks counts for more than one that asks", async () => {
  const host = await hostWith(`({ addGuard }) => {
    addGuard(() => ({ ask: "sure?" }));
    addGuard(({ agent }) => agent === "general" ? "never" : undefined);
    addGuard(() => ({ ask: "" }));
  }`);
  expect(await host.check(call)).toEqual({
    blocked: "Blocked by the plugin 'kit': never",
    plugin: "kit",
  });
  expect(await host.check({ ...call, agent: "coding" })).toEqual({
    ask: "Asked by the plugin 'kit': sure? Asked by the plugin 'kit'",
  });
});

test("context goes along with a message, also to helpers, but is not shown as the user's", async () => {
  const host = await hostWith(`({ addContext }) => {
    addContext(({ message, isHelper }) => "ticket for " + message + " " + isHelper);
    addContext(() => "  ");
    addContext(() => { throw new Error("broken"); });
  }`);
  using model = startModel(({ messages }) => {
    const last = JSON.stringify(messages.at(-1));
    return last.includes("Go on")
      ? modelCall("delegate", { agent: "general", task: "the task" })
      : answer("ok");
  });
  using setup = startTestWork(model.url, { plugins: host });
  await replyTo("Go on", setup.work);
  const [first, helper] = model.requests.map(lastMessage);
  expect(first).toContain("kit: ticket for Go on false");
  expect(helper).toContain("kit: ticket for the task true");
  const [message] = setup.work.session.conversation.messages;
  expect(withoutNotes(messageText(message)).trim()).toBe("Go on");
  // Anyone may have written it, so auto mode has to be careful.
  expect(setup.work.outside.isThere).toBe(true);
  const { messages } = setup.work.session.conversation;
  expect(new OutsideText(messages).isThere).toBe(true);
});

test("a filter changes what the model sees of a result, and fails closed", async () => {
  const main = `({ addResultFilter }) => addResultFilter(({ tool, input, output }) => {
    if (input.path === "bad.txt") throw new Error("broken");
    if (input.path === "slow.txt") return new Promise(() => {});
    return output.replaceAll("Jane Doe", "[name]");
  })`;
  const host = await hostWith(main, 100);
  for (const name of ["a", "bad", "slow"])
    await Bun.write(`${name}.txt`, `${name} by Jane Doe`);
  await Bun.write("plain.txt", "nothing in it");
  using model = startModel(({ messages }) =>
    messages.length === 1
      ? [
          start({ input_tokens: 1 }) +
            ["a", "bad", "slow", "plain"]
              .map((name, index) =>
                toolBlock("read_file", { path: `${name}.txt` }, index),
              )
              .join("") +
            stop("tool_use"),
        ]
      : answer("ok"),
  );
  using setup = startTestWork(model.url, { plugins: host });
  await replyTo("Go on", setup.work);
  const results = model.requests
    .at(-1)!
    .messages.at(-1)!
    .content.map((block: object) => JSON.stringify(block));
  expect(results[0]).toContain("a by [name]");
  expect(results[0]).toContain("Changed by the user's plugin kit");
  expect(results[1]).toContain("Withheld: the plugin 'kit'");
  expect(results[1]).toContain("broken");
  expect(results[2]).toContain("Withheld: the plugin 'kit'");
  expect(results[3]).toContain("nothing in it");
  expect(results[3]).not.toContain("plugin");
  expect(JSON.stringify(results)).not.toContain("Jane");
  expect(JSON.stringify(setup.work.session.conversation)).not.toContain("Jane");
});

test("a plugin hears of a summary", async () => {
  const host = await hostWith(`({ folder, on }) =>
    on("summarized", (event) => Bun.write(folder + "/seen", JSON.stringify(event)))`);
  using model = startModel(() => answer("a summary"));
  using setup = startTestWork(model.url, { plugins: host });
  await replyTo("one", setup.work);
  await replyTo("two", setup.work);
  await compact("", setup.work);
  await host.close();
  expect(
    await Bun.file(join(root, "plugins", "kit", "seen")).json(),
  ).toMatchObject({
    conversation: setup.work.session.id,
    byUser: true,
  });
});
