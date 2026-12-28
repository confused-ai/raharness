import { errorMessage } from "../errors";
import { logEvent } from "../logger";
import { archiveOwnSkill } from "./own";
import { MAX_IDLE_DAYS } from "./records";
import type { SkillSet } from "./skill-set";

/**
 * Moves skills that the harness learned by itself, but that nobody uses, to the
 * archive: each one takes space in every request. Those that the user wrote,
 * added, changed or brought back always stay. Returns what to tell the user.
 */
export async function tidySkills(
  skills: SkillSet,
): Promise<string | undefined> {
  const { ownFolder, records } = skills;
  if (!ownFolder || !records) return undefined;
  const archived: string[] = [];
  try {
    for (const skill of records.countDay(skills.own)) {
      await archiveOwnSkill(skill, ownFolder);
      records.forget(skill.name);
      archived.push(skill.name);
    }
  } catch (error) {
    // Nothing is lost, and the next start tries again.
    logEvent("warn", "skill.tidying_failed", "harness", {
      error: errorMessage(error),
    });
  }
  if (archived.length === 0) return undefined;
  await skills.readOwn();
  logEvent("info", "skill.archived", "harness", {
    skills: archived.join(", "),
  });
  return `[Put away what was learned but not used on ${MAX_IDLE_DAYS} days of work: ${archived.join(", ")}. /skills restore <name> brings one back for good.]`;
}
