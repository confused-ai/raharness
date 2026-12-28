import { realpath } from "node:fs/promises";
import { builtInSkillsFolder } from "../installed";
import { skillApprovalsFile, skillRecordsFile, skillsFolder } from "../paths";
import type { Plugin } from "../plugins/load";
import { SkillApprovals } from "./approvals";
import { loadSkills, projectSkillFolder } from "./load";
import { loadOwnSkills } from "./own";
import { SkillRecords } from "./records";
import { SkillSet } from "./skill-set";

/** Reads the skills of the current project; they are used once the user allows them. */
export async function loadProjectSkills(
  workspace = process.cwd(),
): Promise<Awaited<ReturnType<typeof loadSkills>>> {
  const folder = await projectSkillFolder(workspace);
  return folder
    ? loadSkills(folder, "this project")
    : { skills: [], problems: [] };
}

/** All skills that can be used here. One that fails does not stop the rest. */
export async function openSkills(
  plugins: Pick<Plugin, "skills">[],
): Promise<{ skills: SkillSet; problems: string[] }> {
  const ownFolder = skillsFolder();
  const [builtIn, own, project, workspace] = await Promise.all([
    loadSkills(builtInSkillsFolder(), "built in"),
    loadOwnSkills(ownFolder),
    loadProjectSkills(),
    realpath(process.cwd()),
  ]);
  return {
    skills: new SkillSet({
      builtIn: builtIn.skills,
      fromPlugins: plugins.flatMap(({ skills }) => skills),
      own: own.skills,
      ownFolder,
      records: new SkillRecords(skillRecordsFile()),
      project: project.skills,
      approvals: new SkillApprovals(skillApprovalsFile(), workspace),
    }),
    problems: [builtIn, own, project].flatMap(({ problems }) => problems),
  };
}
