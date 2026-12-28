import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { z } from "zod";
import { splitFrontMatter } from "../agents/load";
import { errorCode, errorMessage } from "../errors";
import { isWithin } from "../paths";
import { isSensitivePath } from "../secrets";

export const SKILL_FILE = "SKILL.md";
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_NAME_CHARS = 64;
const MAX_FILES = 200;
const MAX_FILE_BYTES = 1_000_000;
const MAX_DESCRIPTION_CHARS = 1_024;
const MAX_KEYWORDS = 100;

/** Instructions for one kind of task. See https://agentskills.io/specification. */
export type Skill = {
  /** What the user types after `/`. */
  name: string;
  description: string;
  /** Words and short phrases of messages that it fits. Models do not see them. */
  keywords?: string[];
  instructions: string;
  /** Where it comes from, in words for the user. */
  source: string;
  folder: string;
  /** Its other files, by path within the folder, with the hash of each. */
  files: Map<string, string>;
  /** Changes with everything that is in the folder. */
  version: string;
  /** Agents use it only after the user has started it. */
  onlyByUser: boolean;
};

/** Other keys of the format, such as `license`, are fine but not used. */
const settingsSchema = z.looseObject({
  name: z.string().optional(),
  description: z.string().trim().min(1).max(MAX_DESCRIPTION_CHARS),
  "disable-model-invocation": z.boolean().optional(),
  metadata: z
    .looseObject({ keywords: z.string().optional().catch(undefined) })
    .optional()
    .catch(undefined),
});

function keywordsIn(text = ""): string[] {
  const keywords = text.split(",").map((keyword) => keyword.trim());
  return keywords.filter(Boolean).slice(0, MAX_KEYWORDS);
}

export const hashOf = (content: string | Uint8Array): string =>
  createHash("sha256").update(content).digest("hex");

/** All files of a skill. Links could lead anywhere, so they do not count. */
async function filesIn(folder: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const visit = async (current: string): Promise<void> => {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(current, entry.name);
      // A skill can be a repository. Its history is not part of it.
      if (entry.name === ".git") continue;
      if (entry.isDirectory()) await visit(path);
      if (!entry.isFile() || isSensitivePath(path)) continue;
      if (files.size >= MAX_FILES)
        throw new Error(`it has more than ${MAX_FILES} files`);
      if ((await lstat(path)).size > MAX_FILE_BYTES)
        throw new Error(`${entry.name} is larger than 1 MB`);
      files.set(relative(folder, path), hashOf(await readFile(path)));
    }
  };
  await visit(folder);
  return files;
}

/** Throws if the skill cannot be used. */
export async function loadSkill(
  folder: string,
  folderName: string,
  source: string,
): Promise<Skill> {
  const path = join(folder, SKILL_FILE);
  if (!(await lstat(path)).isFile())
    throw new Error(`${SKILL_FILE} must be a file, not a link`);
  const markdown = await readFile(path, "utf8");
  const { settings, body } = splitFrontMatter(markdown);
  const result = settingsSchema.safeParse(settings);
  if (!result.success) throw new Error(z.prettifyError(result.error));
  const { name = folderName, description } = result.data;
  if (!NAME.test(name) || name.length > MAX_NAME_CHARS)
    throw new Error(
      `its name can have only a-z, 0-9 and single -, up to ${MAX_NAME_CHARS} characters`,
    );
  const files = await filesIn(folder);
  // What was read first is what is used, so it must be what the version says.
  files.set(SKILL_FILE, hashOf(markdown));
  const version = hashOf(JSON.stringify([...files].sort()));
  files.delete(SKILL_FILE);
  return {
    name,
    description,
    keywords: keywordsIn(result.data.metadata?.keywords),
    instructions: body,
    source,
    folder,
    files,
    version,
    onlyByUser: result.data["disable-model-invocation"] ?? false,
  };
}

/**
 * Reads the skills in a folder: each is a folder with a SKILL.md. One that
 * fails does not stop the rest. `prefix` comes before their names.
 */
export async function loadSkills(
  parent: string,
  source: string,
  prefix = "",
): Promise<{ skills: Skill[]; problems: string[] }> {
  const skills: Skill[] = [];
  const problems: string[] = [];
  const entries = await readdir(parent).catch((error) => {
    if (errorCode(error) !== "ENOENT") problems.push(errorMessage(error));
    return [];
  });
  for (const name of entries.sort()) {
    const folder = join(parent, name);
    try {
      const details = await lstat(folder);
      // An agent could change what a link leads to.
      if (details.isSymbolicLink())
        throw new Error("it must be a real folder, not a link");
      if (!details.isDirectory()) continue;
      const skill = await loadSkill(folder, name, source);
      skill.name = `${prefix}${skill.name}`;
      if (skills.some((other) => other.name === skill.name))
        throw new Error(`another one is named ${skill.name} too`);
      skills.push(skill);
    } catch (error) {
      problems.push(
        errorCode(error) === "ENOENT"
          ? `Skill ${name} was skipped: it has no ${SKILL_FILE}`
          : `Skill ${name} was skipped: ${errorMessage(error)}`,
      );
    }
  }
  return { skills, problems };
}

/** Where a project keeps its skills, unless a link leads out of the project. */
export async function projectSkillFolder(
  workspace: string,
): Promise<string | undefined> {
  try {
    const root = await realpath(workspace);
    const folder = await realpath(join(root, ".agents", "skills"));
    return isWithin(root, folder) ? folder : undefined;
  } catch {
    return undefined;
  }
}

/** Throws if anything in its folder is not as it was when the skill was loaded. */
export async function assertUnchanged(skill: Skill): Promise<void> {
  const { name, folder, version, source } = skill;
  const now = await loadSkill(folder, basename(folder), source).catch(
    () => undefined,
  );
  if (now?.version !== version)
    throw new Error(
      `The files of the skill '${name}' have changed since it was loaded, so commands cannot use them. The user can type /skills to load their own skills again; others need a restart.`,
    );
}

/** All of its SKILL.md, also the settings. */
export const readSkillText = ({ folder }: Skill): Promise<string> =>
  readFile(join(folder, SKILL_FILE), "utf8");

/** Reads another file of a skill, as it was when the skill was loaded. */
export async function readSkillFile(
  { name, folder, files }: Skill,
  path: string,
): Promise<string> {
  const wanted = relative(folder, join(folder, path));
  const expected = files.get(wanted);
  if (expected === undefined)
    throw new Error(
      `The skill '${name}' has no file '${path}'. ${files.size > 0 ? `Use one of: ${[...files.keys()].join(", ")}.` : "It has no other files."}`,
    );
  const target = await realpath(join(folder, wanted));
  if (!isWithin(await realpath(folder), target))
    throw new Error("The files of a skill must stay in its folder.");
  const content = await readFile(target);
  if (hashOf(content) !== expected)
    throw new Error(
      `'${path}' has changed since the skill was loaded. It can be used again after a restart.`,
    );
  if (content.includes(0))
    throw new Error(`'${path}' is not a text file, so it cannot be shown.`);
  return content.toString("utf8");
}
