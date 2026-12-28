import { printable, withoutControls } from "../printable";
import type { Skill } from "../skills/load";
import { loadProjectSkills } from "../skills/open";
import type { SkillSet } from "../skills/skill-set";
import type { Choice, Command } from "./commands";

const MAX_DESCRIPTION_CHARS = 100;

const lineOf = ({ name, description, source, onlyByUser }: Skill): string =>
  `/${name} (${source}${onlyByUser ? ", only when you start it" : ""}): ${printable(description, MAX_DESCRIPTION_CHARS)}`;

/** Tells about skills of the project that the user has not allowed yet. */
export function waitingSkills(skills: SkillSet): string | undefined {
  const names = skills.waiting.map(({ name }) => name);
  return names.length > 0
    ? `This project has skills that are new or changed, so they are not used: ${names.join(", ")}. A skill is an instruction to the assistant. Read one with /skills <name>, and allow all of them with /skills allow.`
    : undefined;
}

/** What can follow /skills. */
export const skillChoices = (skills: SkillSet): Choice[] => [
  {
    value: "find",
    description: "search the thousands on skills.sh, e.g. video",
    continues: true,
  },
  {
    value: "add",
    description: "copy one from GitHub or a folder, e.g. owner/repository",
    continues: true,
  },
  ...(skills.own.length > 0
    ? [
        {
          value: "remove",
          description: "stop using one of your own; it is kept in an archive",
          continues: true,
        },
      ]
    : []),
  ...(skills.own.some(({ name }) => skills.records?.get(name)?.origin)
    ? [
        {
          value: "update",
          description: "look for newer versions of those you added",
          continues: true,
        },
      ]
    : []),
  {
    value: "restore",
    description: "bring back one that was removed or replaced",
    continues: true,
  },
  ...(skills.waiting.length > 0
    ? [{ value: "allow", description: "use the skills of this project" }]
    : []),
  { value: "forbid", description: "use no skill of this project" },
  ...[...skills.waiting, ...skills.all].map(({ name, description }) => ({
    value: name,
    description: printable(description, MAX_DESCRIPTION_CHARS),
  })),
];

/** The skills as commands, except those whose name is taken. */
export const skillCommands = (
  skills: SkillSet,
  others: Command[],
): Command[] => {
  const taken = new Set(others.map(({ name }) => name));
  return skills.all
    .filter(({ name }) => !taken.has(`/${name}`))
    .map(({ name, description }) => ({
      name: `/${name}`,
      argument: "[text]",
      description: printable(description, MAX_DESCRIPTION_CHARS),
    }));
};

/** Lists, shows and allows skills. Undefined for other input. */
export async function skillsCommand(
  input: string,
  skills: SkillSet,
): Promise<string | undefined> {
  const [command, argument, ...rest] = input.trim().split(/\s+/);
  if (command.toLowerCase() === "/skill") {
    if (argument && skills.find(argument.toLowerCase())) return undefined;
    return `${argument ? `There is no skill '${argument}'.` : "Say which skill."} /skills lists them.`;
  }
  if (command.toLowerCase() !== "/skills") return undefined;
  if (rest.length > 0)
    return "Use /skills, /skills <name>, /skills find [words], /skills add <where>, /skills update [name], /skills remove <name>, /skills restore <name>, /skills allow or /skills forbid.";
  const [project, own] = await Promise.all([
    loadProjectSkills(),
    skills.readOwn(),
  ]);
  const problems = [...own, ...project.problems];
  skills.setProject(project.skills);
  if (argument === "allow") {
    const { waiting } = skills;
    if (waiting.length === 0) return "This project has no new skills to allow.";
    skills.allowProject(true);
    return `Allowed for this project: ${waiting.map(({ name }) => name).join(", ")}. If one changes, it has to be allowed again.`;
  }
  if (argument === "forbid") {
    skills.allowProject(false);
    return "No skill of this project is used any more.";
  }
  if (argument) {
    const name = argument.replace(/^\//, "").toLowerCase();
    // The one that waits is what the user has to decide about.
    const skill =
      skills.waiting.find((each) => each.name === name) ?? skills.find(name);
    if (!skill) return `There is no skill '${argument}'. /skills lists them.`;
    const files = [...skill.files.keys()];
    return withoutControls(
      [
        lineOf(skill),
        `Folder: ${skill.folder}`,
        ...(files.length > 0 ? [`Other files: ${files.join(", ")}`] : []),
        "",
        skill.instructions,
      ].join("\n"),
    );
  }
  const waiting = waitingSkills(skills);
  return [
    "Start one with its name, such as /review. The assistant also uses them by itself when they fit.",
    ...skills.all.map(lineOf),
    "Find more with /skills find <words>, add one with /skills add owner/repository or a folder on this computer, and get newer versions with /skills update. /learn writes one from this conversation.",
    ...problems,
    ...(waiting ? [waiting] : []),
  ].join("\n");
}
