import { errorCode, errorMessage } from "../errors";
import { projectRulesFile, userRulesFile } from "../paths";
import { parseRules, Rules, type RuleSet } from "./rules";

export const USER_RULES = "your rules";
export const PROJECT_RULES = "the project's rules";

async function read(source: string, file: string): Promise<RuleSet[]> {
  try {
    return [parseRules(source, await Bun.file(file).text())];
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw new Error(`Could not read ${file}: ${errorMessage(error)}`);
  }
}

/** Someone else may have written these, so they can only forbid and ask. */
async function readProjectRules(
  file: string,
): Promise<{ sets: RuleSet[]; problems: string[] }> {
  try {
    const sets = await read(PROJECT_RULES, file);
    return {
      sets: sets.map((set) => ({ ...set, allow: [] })),
      problems: sets.some(({ allow }) => allow.length > 0)
        ? [
            `The "allow" rules in ${file} are ignored: only your own file can allow something, ${userRulesFile()}.`,
          ]
        : [],
    };
  } catch (error) {
    const everything = { tool: "*", why: "The project's rules are broken." };
    return {
      sets: [{ source: PROJECT_RULES, deny: [], ask: [everything], allow: [] }],
      problems: [
        `${errorMessage(error)}\nUntil that is fixed and the harness is started again, you are asked about every tool call.`,
      ],
    };
  }
}

/**
 * Throws if the user's own rules cannot be read: without them, something could
 * run that the user has forbidden.
 */
export async function loadRules(
  userFile = userRulesFile(),
  projectFile = projectRulesFile(),
): Promise<{ rules: Rules; problems: string[] }> {
  const own = await read(USER_RULES, userFile);
  const project = await readProjectRules(projectFile);
  return {
    rules: new Rules([...own, ...project.sets]),
    problems: project.problems,
  };
}
