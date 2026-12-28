import { basename, join, relative } from "node:path";
import { errorMessage } from "../errors";
import { pluginSettingsFile } from "../paths";
import type { PluginHost } from "../plugins/host";
import {
  draftOf,
  installPlugin,
  uninstallPlugin,
  type Draft,
} from "../plugins/install";
import { readPlugin, type Plugin } from "../plugins/load";
import { PLUGIN_NAME, readPluginSettings } from "../plugins/settings";
import { showHidden } from "../printable";
import {
  findFoldersWith,
  openSkillSource,
  parseSkillSource,
} from "../skills/source";
import type { View } from "./view";

const CHANGE = /^\/plugins\s+(\S+)(?:\s+([\s\S]*))?$/i;
/** A source, a plugin in it, and what it should be called. */
const REQUEST =
  /^(?:"([^"]+)"|'([^']+)'|(\S+))(?:\s+(?!as\s)(\S+))?(?:\s+as\s+(\S+))?$/i;
const HOW_TO =
  "Use /plugins to list them, /plugins add owner/repository (or an address on GitHub, or a folder on this computer such as ./my-plugin), /plugins remove <name>, or /plugins reload after you changed one or its settings.";
const MAX_CHOICES = 9;
const MAX_SHOWN_FILES = 40;

export const isPluginChange = (input: string): boolean => CHANGE.test(input);

type Context = {
  /** The user's folder, which holds the plugins and their settings. */
  root: string;
  host: PluginHost;
  view: Pick<View, "note" | "choose">;
  signal: AbortSignal;
  /**
   * Loads all plugins again. Returns what does not work. Throws, with the plugins
   * as they were, if one that is in use would get lost.
   */
  reload: () => Promise<string[]>;
  openSource?: typeof openSkillSource;
};

const listed = (what: string, names: string[]): string[] =>
  names.length > 0 ? [`${what}: ${names.join(", ")}`] : [];

/** Packages that it needs, but does not bring along. */
async function missingPackages({ folder, files }: Draft): Promise<string[]> {
  if (!files.includes("package.json")) return [];
  if (files.some((file) => file.startsWith("node_modules/"))) return [];
  const { dependencies } = (await Bun.file(join(folder, "package.json"))
    .json()
    .catch(() => ({}))) as { dependencies?: object };
  return Object.keys(dependencies ?? {});
}

/** All that the user can go by. Its code is too long to show here. */
async function describeDraft(
  plugin: Plugin,
  draft: Draft,
  from: string,
): Promise<string> {
  const { name, manifest, commands, agents, skills, servers } = plugin;
  const shown = draft.files.slice(0, MAX_SHOWN_FILES);
  const more = draft.files.length - shown.length;
  return showHidden(
    [
      `Plugin ${name} ${manifest.version}, from ${from}`,
      manifest.description,
      "",
      ...listed("Main file", manifest.main ? [manifest.main] : []),
      ...listed(
        "Commands",
        commands.map((command) => `/${name}:${command.name}`),
      ),
      ...listed(
        "Agents",
        agents.map((agent) => agent.name),
      ),
      ...listed(
        "Skills",
        skills.map((skill) => skill.name),
      ),
      // The programs that they start, and where they send something.
      ...Object.entries(servers).map(
        ([server, { allow: _, ...settings }]) =>
          `MCP server ${server}: ${JSON.stringify(settings)}`,
      ),
      ...listed("Needs packages that are not with it", [
        ...(await missingPackages(draft)),
      ]),
      ...listed("Links, which are left out", draft.links),
      `Files (${draft.files.length}, ${Math.ceil(draft.bytes / 1_000)} KB):`,
      ...shown.map((file) => `  ${file}`),
      ...(more > 0 ? [`  and ${more} more`] : []),
      "",
      `You can read them until you answer, in ${draft.folder}`,
    ].join("\n"),
  );
}

/** Whether something of it runs as a program, not only as text for agents. */
const runsCode = ({ manifest, servers }: Plugin): boolean =>
  manifest.main !== undefined ||
  Object.values(servers).some((server) => "command" in server);

async function addFrom(
  folder: string,
  name: string,
  from: string,
  { root, host, view, signal, reload }: Context,
): Promise<string> {
  const draft = await draftOf(folder, root, signal);
  try {
    const plugin = await readPlugin(draft.folder, name, { allow: [] });
    const current = host.plugins.find((each) => each.name === name);
    view.note(await describeDraft(plugin, draft, from));
    const { version } = plugin.manifest;
    const settings = (await readPluginSettings(pluginSettingsFile(root)))[name];
    const allowed = settings?.allow.length
      ? ` Your settings let these tools of it run without asking: ${settings.allow.join(", ")}.`
      : "";
    const answer = await view.choose(
      `${current ? `Replace the plugin ${name} ${current.manifest.version} with version ${version}?` : `Add the plugin ${name}?`} ${
        runsCode(plugin)
          ? "Its code runs outside the sandbox and can do everything that you can. Add it only if you trust who wrote it."
          : "It has no code of its own, but agents follow its texts."
      }${showHidden(allowed)}`,
      [current ? "Yes, replace it" : "Yes, add it", "No"],
      signal,
    );
    if (answer?.choice !== 0) return `${name} was not added.`;
    const undo = await installPlugin(draft, name, root);
    let problems: string[];
    try {
      problems = await reload();
    } catch (error) {
      await undo();
      return `${name} was not added, and the plugins stay as they were. ${errorMessage(error)}`;
    }
    const isUsed = host.plugins.some((each) => each.name === name);
    return [
      isUsed
        ? `Added ${name}. /plugins shows what it adds.`
        : `Added ${name}, but it is not used yet. If it needs settings, write them to "config" in ${pluginSettingsFile(root)}, then use /plugins reload.`,
      ...problems,
    ].join("\n");
  } finally {
    await draft.close();
  }
}

/** The folder with the plugin that the user means, or what to tell them. */
async function pick(
  folders: string[],
  nameOf: (folder: string) => string,
  wanted: string | undefined,
  { view, signal }: Context,
): Promise<{ folder: string } | string> {
  const names = showHidden(folders.map(nameOf).join(", "));
  const possible = wanted
    ? folders.filter((folder) => nameOf(folder) === wanted.toLowerCase())
    : folders;
  if (possible.length === 1) return { folder: possible[0] };
  if (possible.length === 0)
    return folders.length === 0
      ? "There is no folder with a plugin.json, so there is no plugin for this harness."
      : `There is no plugin '${showHidden(wanted ?? "")}'. Use one of: ${names}.`;
  if (possible.length > MAX_CHOICES)
    return `There are ${possible.length} plugins. Add the name of the one you want at the end: ${names}.`;
  const answer = await view.choose(
    "Which plugin?",
    [...possible.map((folder) => showHidden(nameOf(folder))), "None"],
    signal,
  );
  const folder = possible[answer?.choice ?? -1];
  return folder ? { folder } : "No plugin was added.";
}

async function add(argument: string, context: Context): Promise<string> {
  const { view, signal, openSource = openSkillSource } = context;
  const [, double, single, plain, wanted, as] = REQUEST.exec(argument) ?? [];
  const from = double ?? single ?? plain;
  const source = from && parseSkillSource(from);
  if (!source) return HOW_TO;
  if (source.kind === "git") view.note(`Downloading ${source.url} ...`);
  const opened = await openSource(source, signal);
  try {
    const { root, name: rootName } = opened;
    const nameOf = (folder: string): string =>
      (folder === root ? rootName : basename(folder)).toLowerCase();
    const folders = await findFoldersWith("plugin.json", root, signal);
    const picked = await pick(folders, nameOf, wanted, context);
    if (typeof picked === "string") return picked;
    const name = as?.toLowerCase() ?? nameOf(picked.folder);
    if (!PLUGIN_NAME.test(name))
      return `'${showHidden(name)}' cannot be the name of a plugin: it can have up to 24 of a-z, 0-9 and -. Choose one: /plugins add ${showHidden(argument)} as <name>`;
    const inside = relative(root, picked.folder);
    return await addFrom(
      picked.folder,
      name,
      `${from}${inside && ` (${inside})`}`,
      context,
    );
  } finally {
    await opened.close();
  }
}

async function remove(argument: string, context: Context): Promise<string> {
  const { root, host, view, signal, reload } = context;
  const name = argument.trim().toLowerCase();
  const settings = await readPluginSettings(pluginSettingsFile(root));
  const names = [...new Set([...Object.keys(settings), ...host.unused])].sort();
  if (!names.includes(name))
    return names.length > 0
      ? `Say which plugin to remove: ${showHidden(names.join(", "))}.`
      : "There are no plugins, so there is nothing to remove.";
  const guards = host.plugins.find((each) => each.name === name)?.guards.length;
  const answer = await view.choose(
    `Remove the plugin ${name}?${guards ? " What it checks is then no longer checked." : ""}${settings[name]?.required ? " You set that the harness must not start without it." : ""} It is kept in an archive, with its settings.`,
    ["Yes, remove it", "No"],
    signal,
  );
  if (answer?.choice !== 0) return "Nothing was removed.";
  const { kept, undo } = await uninstallPlugin(name, root);
  try {
    const problems = await reload();
    return [
      `Removed ${name}.${kept ? ` It is kept in ${kept}.` : ""}`,
      ...problems,
    ].join("\n");
  } catch (error) {
    await undo();
    return `${name} was not removed, and the plugins stay as they were. ${errorMessage(error)}`;
  }
}

/** Runs /plugins add, remove or reload. Failures are returned as text. */
export async function changePlugins(
  input: string,
  context: Context,
): Promise<string> {
  const [, action = "", argument = ""] = CHANGE.exec(input) ?? [];
  try {
    switch (action.toLowerCase()) {
      case "add":
        return await add(argument.trim(), context);
      case "remove":
        return await remove(argument, context);
      case "reload": {
        const problems = await context.reload().catch((error: unknown) => {
          throw new Error(
            `The plugins stay as they were. ${errorMessage(error)}`,
          );
        });
        const shown = context.host.describe();
        const others = problems.filter((problem) => !shown.includes(problem));
        return ["Loaded the plugins again.", shown, ...others].join("\n");
      }
      default:
        return HOW_TO;
    }
  } catch (error) {
    return showHidden(errorMessage(error));
  }
}
