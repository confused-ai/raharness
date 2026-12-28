import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { SKILL_FILE, loadSkill, loadSkills, type Skill } from "./load";

export const loadOwnSkills = (folder: string) => loadSkills(folder, "your own");

/** Where skills go that were removed or replaced, beside the user's own. */
const archiveOf = (parent: string): string =>
  join(dirname(parent), "skills-archive");

/** The folders with archived versions of a skill, the newest first. */
async function entriesOf(name: string, parent: string): Promise<string[]> {
  const entries = await readdir(archiveOf(parent)).catch(() => []);
  return entries
    .filter((entry) => entry.slice(0, entry.lastIndexOf("@")) === name)
    .sort()
    .reverse();
}

/** The archived versions of a skill, the newest first. */
async function archived(name: string, parent: string): Promise<Skill[]> {
  const entries = await entriesOf(name, parent);
  const versions = await Promise.all(
    entries.map((entry) =>
      loadSkill(join(archiveOf(parent), entry), name, "archived").catch(
        () => [],
      ),
    ),
  );
  return versions.flat();
}

/** The version of a skill that was removed or replaced last. */
export const archivedSkill = async (
  name: string,
  parent: string,
): Promise<Skill | undefined> => (await archived(name, parent))[0];

/** The names of all skills in the archive. */
export async function archivedNames(parent: string): Promise<string[]> {
  const entries = await readdir(archiveOf(parent)).catch(() => []);
  const names = entries
    .filter((entry) => entry.includes("@"))
    .map((entry) => entry.slice(0, entry.lastIndexOf("@")));
  return [...new Set(names)].sort();
}

/**
 * The folder for the next version. Its time is later than that of all others, also
 * if the clock did not move on or was set back.
 */
async function nextEntry(name: string, parent: string): Promise<string> {
  const [newest = ""] = await entriesOf(name, parent);
  const last = Date.parse(
    newest
      .slice(newest.lastIndexOf("@") + 1)
      .replace(/T(\d+)-(\d+)-/, "T$1:$2:"),
  );
  const time = new Date(Math.max(Date.now(), (last || 0) + 1));
  return `${name}@${time.toISOString().replaceAll(":", "-")}`;
}

/** Moves a skill to the archive, where each version is kept once. Returns where it is. */
export async function archiveOwnSkill(
  { name, version, folder }: Skill,
  parent: string,
): Promise<string> {
  const same = (await archived(name, parent)).filter(
    (other) => other.version === version,
  );
  const archive = archiveOf(parent);
  await mkdir(archive, { recursive: true });
  const target = join(archive, await nextEntry(name, parent));
  await rename(folder, target);
  for (const other of same) await rm(other.folder, { recursive: true });
  return target;
}

/**
 * Copies a skill to the user's own, in place of `replaced`, which is archived. Only the files that
 * the skill was loaded with are copied, and only if they are still the same.
 */
export async function saveOwnSkill(
  skill: Skill,
  replaced: Skill | undefined,
  parent: string,
): Promise<void> {
  await mkdir(parent, { recursive: true });
  const target = replaced?.folder ?? join(parent, skill.name);
  if (!replaced && (await lstat(target).catch(() => undefined)))
    throw new Error(
      `${target} is in the way. It has no skill that works: remove it first.`,
    );
  // Beside the folder: a skill that is only half there must never be loaded.
  const draft = await mkdtemp(join(dirname(parent), "new-skill-"));
  try {
    const copy = join(draft, "new");
    for (const file of [SKILL_FILE, ...skill.files.keys()]) {
      await mkdir(dirname(join(copy, file)), { recursive: true });
      await cp(join(skill.folder, file), join(copy, file));
    }
    const copied = await loadSkill(copy, skill.name, skill.source);
    if (copied.version !== skill.version || copied.name !== skill.name)
      throw new Error("Its files changed in the meantime. Try again.");
    const old = replaced && (await archiveOwnSkill(replaced, parent));
    try {
      await rename(copy, target);
    } catch (error) {
      if (old) await rename(old, target);
      throw error;
    }
  } finally {
    await rm(draft, { recursive: true, force: true });
  }
}
