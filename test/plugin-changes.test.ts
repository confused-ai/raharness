import {
  afterEach,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { mkdir, readdir, readFile, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { changePlugins, isPluginChange } from "../src/cli/plugin-changes";
import { PluginHost } from "../src/plugins/host";
import { loadPlugins } from "../src/plugins/load";
import { answer, enterWorkspace, startCli, startModel } from "./support";

setDefaultTimeout(20_000);

const home = process.cwd();
let workspace: string;
let root: string;

beforeEach(async () => {
  workspace = await enterWorkspace();
  root = join(workspace, ".raharness");
  await mkdir(root);
});
afterEach(() => process.chdir(home));

const manifest = (version: string, more = {}) =>
  JSON.stringify({ apiVersion: 1, version, description: "a test", ...more });
const saying = (text: string) =>
  `export default ({ addCommand }) => addCommand({ name: "hi", description: "d", run: () => "${text}" });`;

async function write(folder: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files))
    await Bun.write(join(workspace, folder, file), text);
}
const settings = () =>
  Bun.file(join(root, "raharness-plugins.json")).json() as Promise<{
    plugins: Record<string, object>;
  }>;

/** A harness of which only the plugins are real. */
async function harness(picks: string[] = []) {
  const host = new PluginHost(await loadPlugins(root));
  const notes: string[] = [];
  const questions: string[] = [];
  const signal = new AbortController().signal;
  return {
    host,
    notes,
    questions,
    picks,
    say: (text: string) => host.runCommand(text, signal),
    change: (input: string) =>
      changePlugins(input, {
        root,
        host,
        signal,
        view: {
          note: (text) => void notes.push(text),
          choose: async (title, choices) => {
            questions.push(title);
            const pick = picks.shift();
            if (pick === undefined) return undefined;
            return {
              choice: choices.findIndex((choice) => choice.startsWith(pick)),
              text: "",
            };
          },
        },
        reload: async () => {
          const next = await loadPlugins(
            root,
            host.plugins.map(({ name }) => name),
          );
          await host.replace(next);
          return next.problems;
        },
      }),
  };
}

const leftovers = async () =>
  (await readdir(root)).filter((name) => name.startsWith("new-plugin-"));

test("only changes are taken for changes", () => {
  expect(isPluginChange("/plugins")).toBe(false);
  expect(isPluginChange("/plugins reload")).toBe(true);
  expect(isPluginChange("/plugins add a/b")).toBe(true);
});

test("adds a plugin after showing what it is, updates it and removes it", async () => {
  await write("kit", {
    "plugin.json": manifest("1.0.0", { main: "main.ts" }),
    "main.ts": `import { text } from "./text"; ${saying("${text}").replaceAll('"${text}"', "text")}`,
    "text.ts": `export const text = "one";`,
    "package.json": JSON.stringify({ dependencies: { "left-pad": "1" } }),
    "mcp.json": JSON.stringify({
      mcpServers: { files: { command: "serve-files", args: ["--all"] } },
    }),
    ".git/config": "secret address",
  });
  await symlink("/etc/hosts", join(workspace, "kit", "hosts"));
  const it = await harness(["No", "Yes", "Yes", "Yes"]);

  expect(await it.change("/plugins add ./kit")).toBe("kit was not added.");
  expect(it.host.plugins).toEqual([]);
  expect(await leftovers()).toEqual([]);

  expect(await it.change("/plugins add ./kit")).toContain("Added kit.");
  const [shown] = it.notes;
  for (const part of [
    "Plugin kit 1.0.0, from ./kit",
    "Main file: main.ts",
    '"command":"serve-files","args":["--all"]',
    "Needs packages that are not with it: left-pad",
    "left out: hosts",
    "  text.ts",
  ])
    expect(shown).toContain(part);
  expect(shown).not.toContain(".git");
  expect(it.questions[0]).toContain("outside the sandbox");
  expect(await it.say("/kit:hi")).toBe("one");
  expect(await settings()).toEqual({ plugins: { kit: {} } });

  // What the user set for it stays when it is replaced.
  await Bun.write(
    join(root, "raharness-plugins.json"),
    JSON.stringify({ plugins: { kit: { allow: ["*"], config: { a: 1 } } } }),
  );
  await write("kit", {
    "plugin.json": manifest("2.0.0", { main: "main.ts" }),
    "text.ts": `export const text = "two";`,
  });
  expect(await it.change("/plugins add ./kit")).toContain("Added kit.");
  expect(it.questions.at(-1)).toContain("Replace the plugin kit 1.0.0");
  expect(it.questions.at(-1)).toContain("run without asking: *");
  // Also a file that the main file imports is the new one.
  expect(await it.say("/kit:hi")).toBe("two");
  expect(await settings()).toMatchObject({
    plugins: { kit: { allow: ["*"], config: { a: 1 } } },
  });

  expect(await it.change("/plugins remove kit")).toContain("Removed kit.");
  expect(it.host.plugins).toEqual([]);
  expect(await settings()).toEqual({ plugins: {} });
  const archive = join(root, "plugins-archive");
  const kept = (await readdir(archive)).sort();
  expect(kept).toHaveLength(2);
  expect(
    await Bun.file(join(archive, kept[1], "raharness-settings.json")).json(),
  ).toMatchObject({ config: { a: 1 } });
  expect(await leftovers()).toEqual([]);
});

test("a new version that does not work changes nothing", async () => {
  await write("kit", {
    "plugin.json": manifest("1.0.0", { main: "main.ts" }),
    "main.ts": saying("one"),
  });
  const it = await harness(["Yes", "Yes"]);
  await it.change("/plugins add ./kit");
  await write("kit", {
    "plugin.json": manifest("2.0.0", { main: "main.ts" }),
    "main.ts": `throw new Error("no luck");`,
  });
  const said = await it.change("/plugins add ./kit");
  expect(said).toContain("stay as they were");
  expect(said).toContain("no luck");
  expect(await it.say("/kit:hi")).toBe("one");
  expect(
    await readFile(join(root, "plugins", "kit", "plugin.json"), "utf8"),
  ).toContain("1.0.0");
  expect(await readdir(join(root, "plugins-archive"))).toEqual([]);
});

test("a new plugin that needs settings is kept, and works once it has them", async () => {
  await write("kit", {
    "plugin.json": manifest("1.0.0", { main: "main.ts" }),
    "main.ts": `export default ({ config }) => { if (!config.key) throw new Error("needs a key"); }`,
  });
  const it = await harness(["Yes"]);
  const said = await it.change("/plugins add ./kit as other");
  expect(said).toContain("not used yet");
  expect(said).toContain("needs a key");
  expect(await it.change("/plugins reload")).toContain("needs a key");
  await Bun.write(
    join(root, "raharness-plugins.json"),
    JSON.stringify({ plugins: { other: { config: { key: "k" } } } }),
  );
  expect(await it.change("/plugins reload")).toContain("other 1.0.0");
  expect(it.host.plugins.map(({ name }) => name)).toEqual(["other"]);
});

test("reload keeps the plugins if one in use would get lost", async () => {
  await write(".raharness/plugins/rules", {
    "plugin.json": manifest("1.0.0", { main: "main.ts" }),
    "main.ts": `export default ({ addGuard }) => addGuard(() => "no");`,
  });
  await write(".raharness", {
    "raharness-plugins.json": JSON.stringify({ plugins: { rules: {} } }),
  });
  const it = await harness();
  await write(".raharness/plugins/rules", { "main.ts": "export default 1" });
  expect(await it.change("/plugins reload")).toContain("stay as they were");
  expect(
    await it.host.check({ tool: "a", input: {}, agent: "general" }),
  ).toMatchObject({ blocked: expect.stringContaining("no") });
  // The user can still decide to go on without it.
  await write(".raharness", {
    "raharness-plugins.json": JSON.stringify({
      plugins: { rules: { enabled: false } },
    }),
  });
  await it.change("/plugins reload");
  expect(it.host.plugins).toEqual([]);
});

test("picks one of several plugins, and says what is wrong", async () => {
  await write("many", {
    "a/plugin.json": manifest("1.0.0"),
    "b/plugin.json": manifest("1.0.0"),
    "Not_A_Name/plugin.json": manifest("1.0.0"),
  });
  await mkdir(join(workspace, "none"));
  const it = await harness(["b", "Yes", "Yes"]);
  expect(await it.change("/plugins add ./many")).toContain("Added b.");
  expect(it.questions[1]).toContain("no code of its own");
  expect(await it.change("/plugins add ./many a")).toContain("Added a.");
  expect(await it.change("/plugins add ./many c")).toContain("no plugin 'c'");
  expect(await it.change("/plugins add ./many not_a_name")).toContain(
    "as <name>",
  );
  expect(await it.change("/plugins add ./none")).toContain("no plugin for");
  expect(await it.change("/plugins add")).toContain("owner/repository");
  expect(await it.change("/plugins upgrade")).toContain("owner/repository");
  expect(await it.change("/plugins remove c")).toContain("a, b");
  await rm(join(root, "plugins", "a"), { recursive: true });
  it.picks.push("Yes");
  expect(await it.change("/plugins remove a")).toBe("Removed a.");
});

test("the CLI reloads commands, agents and skills, and tells the plugin", async () => {
  await write(".raharness/plugins/kit", {
    "plugin.json": manifest("1.0.0", { main: "main.ts" }),
    "main.ts": `import { appendFileSync } from "node:fs";
export default ({ addCommand, on, folder }) => {
  const log = (text) => appendFileSync(folder + "/log", "1 " + text + "\\n");
  on("conversationStart", ({ messages }) => log("start " + messages));
  on("conversationEnd", ({ messages }) => log("end " + messages));
  addCommand({ name: "change", description: "d", run: async () => {
    const own = await Bun.file(folder + "/main.ts").text();
    await Bun.write(folder + "/main.ts",
      own.replaceAll("1 ", "2 ").replace('"change"', '"changed"'));
    await Bun.write(folder + "/agents/late.md", "---\\ndescription: came late\\n---\\nHelp.");
    return "Changed.";
  } });
};`,
  });
  await write(".raharness", {
    "raharness-plugins.json": JSON.stringify({ plugins: { kit: {} } }),
  });
  using model = startModel(() => answer("ok"));
  const { cli, output } = startCli(model.url, workspace, [
    "hello",
    "/new",
    "/kit:change",
    "/plugins reload",
    "/help",
    "again",
    "/exit",
  ]);
  const shown = await output;
  expect(await cli.exited).toBe(0);
  expect(shown).toContain("Loaded the plugins again.");
  expect(shown).toContain("/kit:changed");
  const tools = (index: number) => JSON.stringify(model.requests[index].tools);
  expect(tools(0)).not.toContain("came late");
  expect(tools(model.requests.length - 1)).toContain("kit:late: came late");
  expect(
    (await readFile(join(root, "plugins", "kit", "log"), "utf8")).split("\n"),
  ).toEqual([
    "1 start 0",
    "1 end 2",
    "1 start 0",
    "1 end 0",
    "2 start 0",
    "2 end 2",
    "",
  ]);
});
