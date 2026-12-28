import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, relative } from "node:path";
import { pluginSettingsFile } from "../paths";
import { changePluginSettings } from "./settings";

const MAX_FILES = 5_000;
const MAX_BYTES = 50_000_000;
/** Its name keeps tools from reading it: there can be keys in it. */
const KEPT_SETTINGS = "raharness-settings.json";

/** A copy that does not change any more while the user looks at it. */
export type Draft = {
  folder: string;
  files: string[];
  bytes: number;
  /** Links could lead to files that are not part of the plugin. */
  links: string[];
  close: () => Promise<void>;
};

/** Copies a plugin beside the installed ones, where no tool can change it. */
export async function draftOf(
  source: string,
  root: string,
  signal: AbortSignal,
): Promise<Draft> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const parent = await mkdtemp(join(root, "new-plugin-"));
  const folder = join(parent, "plugin");
  const draft: Draft = {
    folder,
    files: [],
    bytes: 0,
    links: [],
    close: () => rm(parent, { recursive: true, force: true }),
  };
  const copy = async (from: string, to: string): Promise<void> => {
    await mkdir(to);
    for (const { name } of await readdir(from, { withFileTypes: true })) {
      if (signal.aborted) throw new Error("Stopped.");
      if (name === ".git") continue;
      const path = join(from, name);
      const shown = relative(source, path);
      const details = await lstat(path);
      if (details.isDirectory()) await copy(path, join(to, name));
      else if (details.isSymbolicLink()) draft.links.push(shown);
      else if (details.isFile()) {
        draft.files.push(shown);
        draft.bytes += details.size;
        if (draft.files.length > MAX_FILES || draft.bytes > MAX_BYTES)
          throw new Error(
            `It is too large: a plugin can have ${MAX_FILES} files and ${MAX_BYTES / 1_000_000} MB.`,
          );
        await copyFile(path, join(to, name));
      }
    }
  };
  try {
    await copy(source, folder);
    draft.files.sort();
    return draft;
  } catch (error) {
    await draft.close();
    throw error;
  }
}

/** Takes back what was changed, if the plugins do not work with it. */
type Undo = () => Promise<void>;

const exists = async (path: string): Promise<boolean> =>
  (await lstat(path).catch(() => undefined)) !== undefined;

/** Moves an installed plugin to the archive. Returns where it is. */
async function archive(name: string, root: string): Promise<string> {
  const folder = join(root, "plugins-archive");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const time = new Date().toISOString().replaceAll(":", "-");
  const target = join(folder, `${name}@${time}`);
  await rename(join(root, "plugins", name), target);
  return target;
}

/** Puts a draft in place, also of an older version, and enables it. */
export async function installPlugin(
  { folder }: Pick<Draft, "folder">,
  name: string,
  root: string,
): Promise<Undo> {
  const target = join(root, "plugins", name);
  const file = pluginSettingsFile(root);
  await mkdir(join(root, "plugins"), { recursive: true });
  const old = (await exists(target)) ? await archive(name, root) : undefined;
  const putBack = async (): Promise<void> => {
    await rm(target, { recursive: true, force: true });
    if (old) await rename(old, target);
  };
  try {
    await rename(folder, target);
    // What the user has set for it stays, also if it was written in advance.
    const before = await changePluginSettings(file, name, (given) => ({
      ...given,
      ...(given && "enabled" in given && { enabled: true }),
    }));
    return async () => {
      await putBack();
      await changePluginSettings(file, name, () => before);
    };
  } catch (error) {
    await putBack();
    throw error;
  }
}

/** Takes a plugin out. It is kept in the archive, with its settings. */
export async function uninstallPlugin(
  name: string,
  root: string,
): Promise<{ kept?: string; undo: Undo }> {
  const target = join(root, "plugins", name);
  const file = pluginSettingsFile(root);
  const before = await changePluginSettings(file, name, () => undefined);
  const restore = () => changePluginSettings(file, name, () => before);
  try {
    if (!(await exists(target)))
      return { undo: async () => void (await restore()) };
    const kept = await archive(name, root);
    const settings = join(kept, KEPT_SETTINGS);
    // Not through a link, which can lead anywhere.
    if (before && (await lstat(kept)).isDirectory())
      await writeFile(settings, `${JSON.stringify(before, null, 2)}\n`, {
        mode: 0o600,
      });
    return {
      kept,
      undo: async () => {
        await rm(settings, { force: true });
        await rename(kept, target);
        await restore();
      },
    };
  } catch (error) {
    await restore();
    throw error;
  }
}
