import { basename, relative } from "node:path";
import { structuredPatch } from "diff";
import { errorMessage } from "../errors";
import { showHidden } from "../printable";
import { parseAddRequest } from "../skills/add-request";
import { searchDirectory } from "../skills/directory";
import { loadSkill, readSkillText, type Skill } from "../skills/load";
import {
  archivedNames,
  archivedSkill,
  archiveOwnSkill,
  saveOwnSkill,
} from "../skills/own";
import type { SkillOrigin } from "../skills/records";
import type { SkillSet } from "../skills/skill-set";
import {
  findSkillFolders,
  openSkillSource,
  type OpenedSource,
  type SkillSource,
} from "../skills/source";
import type { View } from "./view";

const CHANGE =
  /^\/skills\s+(add|find|remove|restore|update)(?:\s+([\s\S]*))?$/i;
const HOW_TO_ADD =
  "Say where the skill is: /skills add owner/repository, an address on GitHub or skills.sh, or a folder on this computer such as ./my-skill or ~/.claude/skills. Add names of skills after it to take only those. A command such as npx skills add ... can be pasted after /skills add.";
/** More than that are listed, for the user to name one. */
const MAX_CHOICES = 9;

export const isSkillChange = (input: string): boolean => CHANGE.test(input);

type Context = {
  skills: SkillSet;
  view: Pick<View, "note" | "choose">;
  signal: AbortSignal;
  openSource?: typeof openSkillSource;
  search?: typeof searchDirectory;
};

type Found = { root: string; skills: Skill[]; problems: string[] };

/** All skills of a source. Throws if none of them works. */
async function skillsOf(
  { root, name }: OpenedSource,
  signal: AbortSignal,
): Promise<Found> {
  const skills: Skill[] = [];
  const problems: string[] = [];
  for (const folder of await findSkillFolders(root, signal))
    try {
      const folderName =
        folder === root ? name.toLowerCase() : basename(folder);
      const skill = await loadSkill(folder, folderName, "your own");
      // Some repositories have the same skill once for each harness.
      if (
        !skills.some(
          (other) =>
            other.name === skill.name && other.version === skill.version,
        )
      )
        skills.push(skill);
    } catch (error) {
      problems.push(
        `${relative(root, folder) || name} cannot be used: ${errorMessage(error)}`,
      );
    }
  if (skills.length === 0)
    throw new Error(
      problems.join("\n") || "There is no folder with a SKILL.md.",
    );
  return { root, skills, problems };
}

/** Some skills have another name than their folder, and are known by both. */
function named(wanted: string, skills: Skill[]): Skill[] {
  const byName = skills.filter(({ name }) => name === wanted);
  return byName.length > 0
    ? byName
    : skills.filter(({ folder }) => basename(folder).toLowerCase() === wanted);
}

/** The skill to add, or what to tell the user. */
async function pick(
  { root, skills, problems }: Found,
  wanted: string | undefined,
  { view, signal }: Context,
): Promise<Skill | string> {
  const names = [...new Set(skills.map(({ name }) => name))].join(", ");
  const possible = wanted ? named(wanted.toLowerCase(), skills) : skills;
  if (possible.length === 1) return possible[0];
  if (possible.length === 0)
    return showHidden(
      [
        `There is no skill '${wanted}'. Use one of: ${names}.`,
        ...problems,
      ].join("\n"),
    );
  if (possible.length > MAX_CHOICES)
    return `There are ${possible.length} skills. Add the names of those you want at the end: ${names}.`;
  const answer = await view.choose(
    "Which skill?",
    [
      ...possible.map(({ name, folder }) =>
        showHidden(`${name} (${relative(root, folder)})`),
      ),
      "None",
    ],
    signal,
  );
  return possible[answer?.choice ?? -1] ?? "No skill was added.";
}

/** Copies a skill. Only `origin` lets it be updated later. */
async function save(
  skill: Skill,
  replaced: Skill | undefined,
  ownFolder: string,
  { skills }: Context,
  origin?: SkillOrigin,
): Promise<void> {
  await saveOwnSkill(skill, replaced, ownFolder);
  if (origin) skills.records?.added(skill, origin);
  else skills.records?.forget(skill.name);
  await skills.readOwn();
}

async function addOne(
  skill: Skill,
  from: string,
  ownFolder: string,
  context: Context,
  origin?: SkillOrigin,
): Promise<string> {
  const { skills, view, signal } = context;
  const { name, files } = skill;
  await skills.readOwn();
  const replaced = skills.own.find((own) => own.name === name);
  if (replaced?.version === skill.version) {
    if (origin) skills.records?.added(skill, origin);
    return `You already have ${name}, and it is the same.`;
  }
  // The assistant will do what it says, so the user has to see all of it.
  view.note(
    showHidden(
      [
        `Skill ${name}, from ${from}`,
        ...(files.size > 0
          ? [`Other files: ${[...files.keys()].join(", ")}`]
          : []),
        "",
        await readSkillText(skill),
      ].join("\n"),
    ),
  );
  // The user's own skills come before all others.
  const hidden = !replaced && skills.find(name);
  const instead = hidden
    ? ` It is used instead of ${name} (${hidden.source}).`
    : "";
  const others =
    files.size > 0
      ? " Its other files are not shown here; commands in the sandbox can run them."
      : "";
  const answer = await view.choose(
    `${replaced ? `Replace your skill ${name} with this one?` : `Add the skill ${name}?`} The assistant will follow what it says.${others}${instead}`,
    [replaced ? "Yes, replace it" : "Yes, add it", "No"],
    signal,
  );
  if (answer?.choice !== 0) return `${name} was not added.`;
  await save(skill, replaced, ownFolder, context, origin);
  return `Added ${name}. Start it with /skill ${name}${skill.onlyByUser ? "." : ", or let the assistant use it when it fits."}`;
}

async function add(argument: string, context: Context): Promise<string> {
  const { skills, view, signal, openSource = openSkillSource } = context;
  const request = parseAddRequest(argument);
  if (!request) return HOW_TO_ADD;
  const { from, source, names } = request;
  const { ownFolder } = skills;
  if (!ownFolder) return "There is no folder for your own skills.";
  if (source.kind === "git") view.note(`Downloading ${source.url} ...`);
  const opened = await openSource(source, signal);
  try {
    const found = await skillsOf(opened, signal);
    const results: string[] = [];
    // Each skill is shown and asked about, also when several are named.
    for (const wanted of names.length > 0 ? names : [undefined]) {
      if (signal.aborted) break;
      const skill = await pick(found, wanted, context);
      results.push(
        typeof skill === "string"
          ? skill
          : await addOne(skill, from, ownFolder, context, {
              source,
              path: relative(found.root, skill.folder),
            }).catch(
              (error: unknown) =>
                `${skill.name} was not added. ${showHidden(errorMessage(error))}`,
            ),
      );
    }
    return results.join("\n") || "No skill was added.";
  } finally {
    await opened.close();
  }
}

const installsText = new Intl.NumberFormat("en", { notation: "compact" });

/** Searches the skills that others published, and adds the chosen one. */
async function find(argument: string, context: Context): Promise<string> {
  const { view, signal, search = searchDirectory } = context;
  const found = (await search(argument, signal)).slice(0, MAX_CHOICES);
  if (found.length === 0)
    return `skills.sh has nothing for '${argument}'. Try one other word.`;
  const answer = await view.choose(
    `${argument ? `Skills for '${argument}'` : "The skills installed most"}, from skills.sh. Anybody can publish there. You see all of a skill before it is added.`,
    [
      ...found.map(({ source, skillId, installs }) =>
        showHidden(
          `${skillId} (${source}, ${installsText.format(installs)} installs)`,
        ),
      ),
      "None",
    ],
    signal,
  );
  const chosen = found[answer?.choice ?? -1];
  return chosen
    ? add(`${chosen.source}@${chosen.skillId}`, context)
    : "No skill was added.";
}

async function remove(argument: string, context: Context): Promise<string> {
  const { skills, view, signal } = context;
  const { ownFolder } = skills;
  await skills.readOwn();
  const name = argument.replace(/^\//, "").toLowerCase();
  const skill = skills.own.find((own) => own.name === name);
  if (!skill || !ownFolder) {
    const names = skills.own.map((own) => own.name).join(", ");
    return names
      ? `Say which of your own skills to remove: ${names}.`
      : "You have added no skills, so there is nothing to remove.";
  }
  const answer = await view.choose(
    `Remove the skill ${name}? It is no longer used, but kept in an archive.`,
    ["Yes, remove it", "No"],
    signal,
  );
  if (answer?.choice !== 0) return "Nothing was removed.";
  const kept = await archiveOwnSkill(skill, ownFolder);
  skills.records?.forget(name);
  await skills.readOwn();
  return `Removed ${name}. /skills restore ${name} brings it back. It is kept in ${kept}.`;
}

/** Brings back the version of a skill that was removed or replaced last. */
async function restore(argument: string, context: Context): Promise<string> {
  const { ownFolder } = context.skills;
  if (!ownFolder) return "There is no folder for your own skills.";
  const name = argument.replace(/^\//, "").toLowerCase();
  const skill = name && (await archivedSkill(name, ownFolder));
  if (skill) return addOne(skill, "your archive", ownFolder, context);
  const names = (await archivedNames(ownFolder)).join(", ");
  return names
    ? `Say which skill to bring back: ${names}.`
    : "No skill was removed or replaced yet, so there is nothing to bring back.";
}

const sourceText = (source: SkillSource): string =>
  source.kind === "git" ? source.url : source.folder;

/** What is different, as in `git diff`. */
function changedLines(before: string, after: string): string[] {
  const { hunks } = structuredPatch("", "", before, after, "", "", {
    context: 3,
  });
  return hunks.flatMap(({ oldStart, newStart, lines }) => [
    `@@ line ${oldStart} -> ${newStart} @@`,
    ...lines,
  ]);
}

function changedFiles(before: Skill, after: Skill): string[] {
  const list = (label: string, names: string[]): string[] =>
    names.length > 0 ? [`${label}: ${names.join(", ")}`] : [];
  const old = [...before.files.keys()];
  const now = [...after.files.keys()];
  return [
    ...list(
      "New files",
      now.filter((file) => !before.files.has(file)),
    ),
    ...list(
      "Changed files",
      now.filter(
        (file) =>
          before.files.has(file) &&
          before.files.get(file) !== after.files.get(file),
      ),
    ),
    ...list(
      "Files that are gone",
      old.filter((file) => !after.files.has(file)),
    ),
  ];
}

type Update = { skill: Skill; origin: SkillOrigin; savedVersion: string };

/** Shows what is new in one skill, and replaces it after a yes. */
async function updateOne(
  { skill: current, origin, savedVersion }: Update,
  found: Found,
  ownFolder: string,
  context: Context,
): Promise<string> {
  const { view, signal } = context;
  const { name } = current;
  const same = found.skills.filter((skill) => skill.name === name);
  const skill =
    same.find(({ folder }) => relative(found.root, folder) === origin.path) ??
    (same.length === 1 ? same[0] : undefined);
  if (!skill)
    return `${name} is not in ${sourceText(origin.source)} any more. Yours stays as it is.`;
  if (skill.version === current.version) return `${name} is up to date.`;
  const isChanged = current.version !== savedVersion;
  if (isChanged && skill.version === savedVersion)
    return `${name} has nothing new. It was changed here since you added it.`;
  const files = changedFiles(current, skill);
  view.note(
    showHidden(
      [
        `What changes in ${name}, from ${sourceText(origin.source)}`,
        ...files,
        "",
        ...changedLines(
          await readSkillText(current),
          await readSkillText(skill),
        ),
      ].join("\n"),
    ),
  );
  const lost = isChanged
    ? " It was changed here since you added it, and the new one does not have those changes."
    : "";
  const others =
    files.length > 0 ? " What is in its other files is not shown here." : "";
  const answer = await view.choose(
    `Update ${name}? The assistant will follow what it says.${others}${lost} The old one is kept in the archive.`,
    ["Yes, update it", "No"],
    signal,
  );
  if (answer?.choice !== 0) return `${name} was not updated.`;
  await save(skill, current, ownFolder, context, {
    ...origin,
    path: relative(found.root, skill.folder),
  });
  return `Updated ${name}. /skills restore ${name} brings the old one back.`;
}

/** Looks where the user's skills came from whether there is a newer version. */
async function update(argument: string, context: Context): Promise<string> {
  const { skills, view, signal, openSource = openSkillSource } = context;
  const { ownFolder, records } = skills;
  if (!ownFolder || !records) return "There is no folder for your own skills.";
  await skills.readOwn();
  const updates = skills.own.flatMap((skill): Update[] => {
    const { origin, version } = records.get(skill.name) ?? {};
    return origin && version ? [{ skill, origin, savedVersion: version }] : [];
  });
  const known = updates.map(({ skill }) => skill.name).join(", ");
  const names = argument.toLowerCase().split(/\s+/).filter(Boolean);
  const results = names
    .map((name) => name.replace(/^\//, ""))
    .filter((name) => !updates.some(({ skill }) => skill.name === name))
    .map((name) =>
      skills.own.some((skill) => skill.name === name)
        ? `It is not known where ${name} came from. Add it once more with /skills add, then it can be updated.`
        : `You have no skill ${name}.${known ? ` Those that can be updated: ${known}.` : ""}`,
    );
  if (updates.length === 0 && names.length === 0)
    return "There is nothing to update: only skills that came with /skills add can be.";
  const wanted = updates.filter(
    ({ skill }) =>
      names.length === 0 ||
      names.some((name) => name.replace(/^\//, "") === skill.name),
  );
  // One download for all that came from the same place.
  const bySource = Map.groupBy(wanted, ({ origin }) =>
    JSON.stringify(origin.source),
  );
  for (const group of bySource.values()) {
    if (signal.aborted) break;
    const [{ origin }] = group;
    const all = group.map(({ skill }) => skill.name).join(", ");
    if (origin.source.kind === "git")
      view.note(`Downloading ${origin.source.url} ...`);
    try {
      const opened = await openSource(origin.source, signal);
      try {
        const found = await skillsOf(opened, signal);
        for (const each of group) {
          if (signal.aborted) break;
          results.push(await updateOne(each, found, ownFolder, context));
        }
      } finally {
        await opened.close();
      }
    } catch (error) {
      results.push(`${all}: no update. ${showHidden(errorMessage(error))}`);
    }
  }
  return results.join("\n") || "Nothing was updated.";
}

const ACTIONS = { add, find, remove, restore, update };

/** Finds, adds, removes, updates or brings back the user's own skills. Never fails. */
export async function changeSkills(
  input: string,
  context: Context,
): Promise<string> {
  const [, action = "", argument = ""] = CHANGE.exec(input) ?? [];
  try {
    const act = ACTIONS[action.toLowerCase() as keyof typeof ACTIONS];
    return await act(argument.trim(), context);
  } catch (error) {
    return `Nothing was changed. ${showHidden(errorMessage(error))}`;
  }
}
