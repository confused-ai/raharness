import type { SettingName } from "../settings";
import type { Tool } from "../tools/tool";
import { matchesPattern } from "../tools/toolbox";
import { USE_SKILL } from "../skills/skill-note";

/** A role for the assistant: what it is told, and what it may use. */
export type Agent = {
  name: string;
  description: string;
  instructions: string;
  /** Names of the tools it can use, in which `*` matches anything. Default: all. */
  tools?: string[];
  /** Names of the skills it can use, written like those of tools. Default: all. */
  skills?: string[];
  /** Used instead of AI_MODEL, and written the same way. */
  model?: string;
  /** Used instead of those in the environment, such as `effort: high`. */
  settings?: Partial<Record<SettingName, string>>;
};

/** Need a key, a browser or a voice. An agent can name them for when there is one. */
const NOT_ALWAYS = ["web_search", "use_browser", "create_media"];

export function toolsFor(
  agent: Agent,
  allTools: Tool[],
): { tools: Tool[]; unmatched: string[] } {
  const { tools: patterns = ["*"], skills } = agent;
  if (!agent.tools && !skills) return { tools: allTools, unmatched: [] };
  const matches = (pattern: string) => (tool: Tool) =>
    matchesPattern(tool.definition.name, pattern);
  const isWanted = (tool: Tool): boolean =>
    tool.definition.name === USE_SKILL && skills
      ? // The skills that it has are of no use without the tool that loads them.
        skills.length > 0
      : patterns.some((pattern) => matches(pattern)(tool));
  return {
    tools: allTools
      .filter(isWanted)
      .map((tool) => tool.forAgent?.(agent) ?? tool),
    unmatched: patterns.filter(
      (pattern) =>
        !NOT_ALWAYS.includes(pattern) && !allTools.some(matches(pattern)),
    ),
  };
}
