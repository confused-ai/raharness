import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * The user's own settings and history. Never read settings from the workspace:
 * they can start programs, and the workspace may come from someone else. The one
 * exception are rules that forbid something; see projectRulesFile.
 */
export const userFolder = (): string => join(homedir(), ".raharness");

export const mcpSettingsFile = (): string =>
  join(userFolder(), "raharness-mcp.json");

export const pluginSettingsFile = (folder = userFolder()): string =>
  join(folder, "raharness-plugins.json");

/** The user's own skills, each in a folder of its own. */
export const skillsFolder = (): string => join(userFolder(), "skills");

/** Which skills of projects the user allowed. */
export const skillApprovalsFile = (): string =>
  join(userFolder(), "raharness-skills.json");

/** Where the user's own skills came from, and which the harness wrote. */
export const skillRecordsFile = (): string =>
  join(userFolder(), "raharness-skill-records.json");

/** Which tools the MCP servers had when they were last asked. */
export const mcpToolsFile = (): string =>
  join(userFolder(), "raharness-mcp-tools.json");

/** What lets the harness use services for the user. Tools can never read it. */
export const signInsFile = (): string =>
  join(userFolder(), "raharness-sign-ins.json");

/** The bot and the account of the user's phone. Tools can never read it. */
export const phoneFile = (): string =>
  join(userFolder(), "raharness-phone.json");

/** Keys that commands can use without seeing them. Tools can never read it. */
export const siteKeysFile = (): string =>
  join(userFolder(), "raharness-site-keys.json");

/** Tasks that run by themselves, and what came of them. */
export const schedulesFolder = (): string => join(userFolder(), "schedules");

/** What the user always allows, forbids, or wants to be asked about. */
export const userRulesFile = (): string =>
  join(userFolder(), "raharness-permissions.json");

/** Rules that come with a project. They can only make the user's stricter. */
export const projectRulesFile = (workspace = process.cwd()): string =>
  join(workspace, ".agents", "permissions.json");

/** What /model check found out about each model. */
export const modelChecksFile = (): string =>
  join(userFolder(), "raharness-models.json");

/** Which checks the user has confirmed for each workspace. */
export const projectChecksFile = (): string =>
  join(userFolder(), "raharness-checks.json");

/** What was spent on each day. */
export const costsFile = (): string => join(userFolder(), "raharness-costs.db");

/** What was allowed and refused. */
export const decisionsFile = (): string =>
  join(userFolder(), "raharness-decisions.db");

/** What the harness did, for finding problems. Agents must not change it. */
export const defaultLogFile = (): string =>
  join(userFolder(), "logs", "harness.log");

/** Versions of the files of each workspace, for /undo. */
export const fileHistoryFolder = (): string => join(userFolder(), "files");

/** Facts for every folder. */
export const memoryFile = (): string => join(userFolder(), "memory.md");

/** Facts that only matter in one folder. Its name is in there for the user. */
export const folderMemoryFile = (workspace: string): string => {
  const name = basename(workspace)
    .replace(/[^\w.-]+/g, "-")
    .slice(0, 40);
  const id = new Bun.CryptoHasher("sha256").update(workspace).digest("hex");
  return join(userFolder(), "memory", `${name}-${id.slice(0, 12)}.md`);
};

export const memoryFiles = (workspace: string) => ({
  everywhere: memoryFile(),
  folder: folderMemoryFile(workspace),
});

/** Where conversations and the results of agents are kept. */
export const historyFolder = (folder = Bun.env.HISTORY_DIR): string =>
  folder?.trim() ? resolve(process.cwd(), folder.trim()) : userFolder();

/**
 * Where the user's settings really are. Tools must not change them, even if they
 * are in the workspace: they apply outside the sandbox at the next start. The
 * same goes for a project's rules, which an agent could make less strict.
 */
export async function settingsPaths(): Promise<string[]> {
  const home = await realpath(homedir()).catch(() => homedir());
  const linked = await Promise.all(
    [
      userFolder(),
      mcpSettingsFile(),
      mcpToolsFile(),
      signInsFile(),
      phoneFile(),
      siteKeysFile(),
      schedulesFolder(),
      pluginSettingsFile(),
      modelChecksFile(),
      projectChecksFile(),
      memoryFile(),
      join(userFolder(), "memory"),
      skillsFolder(),
      skillApprovalsFile(),
      skillRecordsFile(),
      userRulesFile(),
      projectRulesFile(),
    ].map((path) => realpath(path).catch(() => [])),
  );
  return [...new Set([join(home, ".raharness"), ...linked.flat()])];
}

export function isWithin(root: string, target: string): boolean {
  const pathFromRoot = relative(root, target);
  return (
    !isAbsolute(pathFromRoot) &&
    pathFromRoot !== ".." &&
    !pathFromRoot.startsWith(`..${sep}`)
  );
}
