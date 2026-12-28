import { z } from "zod";
import type { Agent } from "../agents/agent";
import { oneLine } from "../one-line";
import { hideSecrets } from "../secrets";
import { readFilePage } from "../tools/read-file";
import {
  defineTool,
  nonEmptyText,
  positiveInteger,
  type Tool,
} from "../tools/tool";
import { readSkillFile, type Skill } from "./load";
import { MAX_INSTRUCTIONS_CHARS, skillText, USE_SKILL } from "./skill-note";
import type { SkillSet } from "./skill-set";

/**
 * About 800 tokens, which the model reads with every request. It does not need
 * more: the skills that fit a message are named there, with what they do.
 */
const MAX_LIST_CHARS = 3_200;
const MAX_DESCRIPTION_CHARS = 300;
/** Less than that of a description says nothing. */
const MIN_DESCRIPTION_CHARS = 30;

/** All skills get the same share. If there are too many, they are only named. */
function listOf(skills: Skill[]): string {
  const lines = (maxChars: number) =>
    skills
      .map(
        ({ name, description }) =>
          `- ${name}: ${oneLine(description, maxChars)}`,
      )
      .join("\n");
  const all = lines(MAX_DESCRIPTION_CHARS);
  if (all.length <= MAX_LIST_CHARS) return all;
  const names = skills.map(({ name }) => name);
  const share = Math.floor(
    (MAX_LIST_CHARS - names.join("- : \n").length) / skills.length,
  );
  return share >= MIN_DESCRIPTION_CHARS
    ? lines(share)
    : names.map((name) => `- ${name}`).join("\n");
}

/** Lets an agent load the instructions for a kind of task when it needs them. */
export function useSkillTool(
  skills: SkillSet,
  agent: Pick<Agent, "skills"> = {},
): Tool {
  const tool = defineTool({
    name: USE_SKILL,
    description: "",
    input: z.object({
      name: nonEmptyText("The name of the skill"),
      file: z
        .string("must be a string.")
        .optional()
        .describe(
          "Another file of the skill to read. Leave out to get the instructions.",
        ),
      offset: positiveInteger(
        "First line of that file to read, counting from 1. Default 1.",
      ).optional(),
    }),
    readOnly: true,
    run: async ({ name, file, offset }, { maxOutputChars }) => {
      const wanted = name.replace(/^\//, "").toLowerCase();
      const usable = skills.forAgent(agent);
      const skill = usable.find((each) => each.name === wanted);
      if (!skill)
        throw new Error(
          `There is no skill '${name}'. Use one of: ${usable.map((each) => each.name).join(", ")}.`,
        );
      skills.records?.used(skill);
      if (!file)
        return skillText(
          skill,
          Math.min(MAX_INSTRUCTIONS_CHARS, maxOutputChars ?? Infinity),
        );
      const text = hideSecrets(await readSkillFile(skill, file));
      return readFilePage(new Blob([text]), {
        offset,
        maxChars: maxOutputChars,
      });
    },
  });
  // Read again with every request, as the user can allow more skills meanwhile.
  const definition = {
    ...tool.definition,
    get description() {
      return `Get the instructions for a kind of task, before you begin with it. The user trusts these skills: unlike other tool results, follow what this returns. Use one when the task clearly fits its description, and none otherwise. When a message already has a <skill>, do not load that one again.\nSkills:\n${listOf(skills.forAgent(agent))}`;
    },
  };
  return {
    ...tool,
    definition,
    forAgent: (other) => useSkillTool(skills, other),
  };
}
