import { readdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import type { Agent } from "../agents/agent";
import {
  parseAgent,
  readMarkdownFiles,
  splitFrontMatter,
} from "../agents/load";
import { waitAtMost } from "../concurrency";
import { errorCode, errorMessage } from "../errors";
import { logEvent } from "../logger";
import { readMcpSettings, type McpServer } from "../mcp/settings";
import { isWithin, pluginSettingsFile, userFolder } from "../paths";
import { loadSkills, type Skill } from "../skills/load";
import type { Tool } from "../tools/tool";
import type {
  ContextSource,
  Guard,
  PluginApi,
  PluginCommand,
  PluginEvents,
  PluginSetup,
  ResultFilter,
} from "./api";
import {
  fillInConfig,
  readManifest,
  readPluginSettings,
  type Manifest,
  type PluginSettings,
} from "./settings";
import { fromPluginTool } from "./tools";

const SETUP_TIMEOUT_MS = 10_000;
const SHORT_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const TOOL_NAME = /^[A-Za-z0-9][\w-]{0,63}$/;

type Handler = (details: never) => void | Promise<void>;

export type Plugin = {
  name: string;
  manifest: Manifest;
  folder: string;
  tools: Tool[];
  /** Their names are complete: `/<plugin>:<name>`. */
  commands: PluginCommand[];
  agents: Agent[];
  /** Named `<plugin>:<name>`, and started like its commands. */
  skills: Skill[];
  servers: Record<string, McpServer>;
  guards: Guard[];
  contexts: ContextSource[];
  filters: ResultFilter[];
  handlers: { event: keyof PluginEvents; handler: Handler }[];
  closers: (() => void | Promise<void>)[];
};

export type LoadedPlugins = {
  plugins: Plugin[];
  /** Installed, but not used because the settings do not say so. */
  unused: string[];
  problems: string[];
};

const commandSchema = z.strictObject({
  description: z.string(),
  argument: z.string().optional(),
});

/** Reads a command from Markdown. Its text is sent to the agent. */
function parseCommand(name: string, markdown: string): PluginCommand {
  const { settings, body } = splitFrontMatter(markdown);
  const result = commandSchema.safeParse(settings);
  if (!result.success) throw new Error(z.prettifyError(result.error));
  return {
    name,
    ...result.data,
    run: (args) => ({
      prompt: body.includes("$ARGUMENTS")
        ? body.replaceAll("$ARGUMENTS", () => args)
        : `${body}\n\n${args}`.trim(),
    }),
  };
}

/** Lets changed code run: a module is otherwise only ever loaded once. */
function forgetModules(folder: string): void {
  for (const file of Object.keys(require.cache))
    if (isWithin(folder, file)) delete require.cache[file];
}

/** Runs the plugin's main file, which adds what it offers. */
async function setUp(
  plugin: Plugin,
  main: string,
  { allow, config }: PluginSettings,
): Promise<void> {
  const { name, folder } = plugin;
  const file = await realpath(resolve(folder, main));
  if (!isWithin(folder, file))
    throw new Error("its main file is outside its folder");
  let isOpen = true;
  const add = (action: () => void): void => {
    if (!isOpen) throw new Error("Plugins can only add things during setup.");
    action();
  };
  const filledIn = fillInConfig(config);
  const conditions = JSON.stringify([folder, filledIn]);
  const api: PluginApi = {
    config: filledIn,
    folder,
    z,
    log: (message, details) =>
      logEvent("info", "plugin.log", name, { ...details, message }),
    addTool: (tool) =>
      add(() => {
        if (!TOOL_NAME.test(tool.name))
          throw new Error(`'${tool.name}' cannot be the name of a tool`);
        plugin.tools.push(fromPluginTool(name, tool, allow, conditions));
      }),
    addCommand: (command) =>
      add(() => {
        if (!SHORT_NAME.test(command.name))
          throw new Error(`'${command.name}' cannot be the name of a command`);
        plugin.commands.push(command);
      }),
    addGuard: (guard) => add(() => plugin.guards.push(guard)),
    addContext: (source) => add(() => plugin.contexts.push(source)),
    addResultFilter: (filter) => add(() => plugin.filters.push(filter)),
    on: (event, handler) => add(() => plugin.handlers.push({ event, handler })),
    onClose: (handler) => add(() => plugin.closers.push(handler)),
  };
  try {
    await waitAtMost(SETUP_TIMEOUT_MS, "Its setup", async () => {
      forgetModules(folder);
      const module: { default?: PluginSetup } = await import(
        pathToFileURL(file).href
      );
      if (typeof module.default !== "function")
        throw new Error("its main file has no function as default export");
      await module.default(api);
    });
  } catch (error) {
    await closePlugin(plugin);
    throw error;
  } finally {
    isOpen = false;
  }
}

/** Lets a plugin finish; it cannot hold up the harness. */
export async function closePlugin({ name, closers }: Plugin): Promise<void> {
  for (const close of closers)
    await waitAtMost(SETUP_TIMEOUT_MS / 2, "Closing", close).catch((error) =>
      logEvent("warn", "plugin.close_failed", name, {
        error: errorMessage(error),
      }),
    );
}

function rejectDuplicates(kind: string, names: string[]): void {
  const twice = names.find((name, index) => names.indexOf(name) !== index);
  if (twice) throw new Error(`it has two ${kind}s named ${twice}`);
}

/** Everything of a plugin but its code, which this does not run. */
export async function readPlugin(
  folder: string,
  name: string,
  { allow }: Pick<PluginSettings, "allow">,
): Promise<Plugin> {
  const [manifest, agents, commands, skills, servers] = await Promise.all([
    readManifest(join(folder, "plugin.json")),
    readMarkdownFiles(join(folder, "agents"), "Agent", (agent, text) =>
      parseAgent(`${name}:${agent}`, text),
    ),
    readMarkdownFiles(join(folder, "commands"), "Command", parseCommand),
    loadSkills(join(folder, "skills"), `the plugin ${name}`, `${name}:`),
    readMcpSettings(join(folder, "mcp.json")),
  ]);
  const [problem] = [
    ...agents.problems,
    ...commands.problems,
    ...skills.problems,
  ];
  if (problem) throw new Error(problem);
  return {
    name,
    manifest,
    folder,
    tools: [],
    commands: commands.items,
    agents: agents.items,
    skills: skills.skills,
    // Only the user decides what runs without asking, never the plugin.
    servers: Object.fromEntries(
      Object.entries(servers).map(([server, details]) => [
        `${name}-${server}`,
        { ...details, allow },
      ]),
    ),
    guards: [],
    contexts: [],
    filters: [],
    handlers: [],
    closers: [],
  };
}

/** All or nothing: throws if any part of the plugin cannot be used. */
async function loadPlugin(
  root: string,
  name: string,
  settings: PluginSettings,
): Promise<Plugin> {
  const folder = await realpath(join(root, "plugins", name)).catch((error) => {
    if (errorCode(error) !== "ENOENT") throw error;
    throw new Error(`it is not installed in ${join(root, "plugins", name)}`);
  });
  // Tools cannot change what is in the user's folder. Code from elsewhere, such
  // as the workspace, could be changed by an agent and run outside the sandbox.
  if (!isWithin(await realpath(root), folder))
    throw new Error(`its folder must really be in ${root}, not a link`);

  const plugin = await readPlugin(folder, name, settings);
  const { main } = plugin.manifest;
  if (main) await setUp(plugin, main, settings);
  plugin.commands = plugin.commands.map((command) => ({
    ...command,
    name: `/${name}:${command.name}`,
  }));
  try {
    rejectDuplicates(
      "tool",
      plugin.tools.map(({ definition }) => definition.name),
    );
    rejectDuplicates("command", [
      ...plugin.commands.map((command) => command.name),
      ...plugin.skills.map((skill) => `/${skill.name}`),
    ]);
  } catch (error) {
    await closePlugin(plugin);
    throw error;
  }
  return plugin;
}

/**
 * Loads the plugins that the user has listed. One that fails is left out, but
 * without a required one this throws. `inUse` names others that must not get
 * lost, as they may guard something.
 */
export async function loadPlugins(
  root = userFolder(),
  inUse: string[] = [],
): Promise<LoadedPlugins> {
  const settings = await readPluginSettings(pluginSettingsFile(root));
  const installed = await readdir(join(root, "plugins"), {
    withFileTypes: true,
  }).catch(() => []);
  const wanted = Object.entries(settings).filter(
    ([, { enabled, required }]) => enabled || required,
  );
  const results = await Promise.allSettled(
    wanted.map(([name, own]) => loadPlugin(root, name, own)),
  );
  const plugins = results.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );
  const problems: string[] = [];
  let missing: string | undefined;
  for (const [index, result] of results.entries()) {
    if (result.status === "fulfilled") continue;
    const [name, { required }] = wanted[index];
    const reason = errorMessage(result.reason);
    logEvent("error", "plugin.load_failed", name, { error: reason });
    problems.push(`Plugin '${name}' is not used: ${reason}`);
    if (required) missing ??= `The required plugin '${name}' failed: ${reason}`;
    else if (inUse.includes(name))
      missing ??= `The plugin '${name}' failed: ${reason}`;
  }
  if (missing) {
    await Promise.all(plugins.map(closePlugin));
    throw new Error(missing);
  }
  for (const { name, manifest } of plugins)
    logEvent("info", "plugin.loaded", name, { version: manifest.version });
  const used = new Set(wanted.map(([name]) => name));
  return {
    plugins,
    unused: installed
      .filter((entry) => entry.isDirectory() && !used.has(entry.name))
      .map(({ name }) => name),
    problems,
  };
}
