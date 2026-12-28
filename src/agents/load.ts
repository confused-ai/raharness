import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import { errorCode, errorMessage } from "../errors";
import {
  asVariables,
  checkSettings,
  isSettingName,
  SETTING_NAMES,
} from "../settings";
import type { Agent } from "./agent";
import { BUILT_IN_AGENTS } from "./built-in";

const FILE_NAME = /^[a-z0-9][a-z0-9-]{0,39}\.md$/;
const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

/** Names, as a list or with commas between them. */
const namesSchema = z
  .union([z.string().transform((list) => list.split(",")), z.string().array()])
  .transform((names) => names.map((name) => name.trim()).filter(Boolean));

const settingsSchema = z.strictObject({
  description: z.string(),
  tools: namesSchema.optional(),
  skills: namesSchema.optional(),
  model: z.string().optional(),
});
const tuningSchema = z.partialRecord(
  z.enum(SETTING_NAMES),
  z.union([z.string(), z.number()]).transform(String),
);

/** Splits Markdown into the settings between `---` lines, and the text after them. */
export function splitFrontMatter(text: string): {
  settings: object;
  body: string;
} {
  const [frontMatter, settings] = FRONT_MATTER.exec(text) ?? [];
  if (frontMatter === undefined || settings === undefined)
    throw new Error("it must start with settings between two --- lines");
  const body = text.slice(frontMatter.length).trim();
  if (!body) throw new Error("it has no instructions");
  return { settings: Bun.YAML.parse(settings) ?? {}, body };
}

/** Reads an agent from Markdown: settings between `---` lines, then instructions. */
export function parseAgent(name: string, text: string): Agent {
  const { settings, body: instructions } = splitFrontMatter(text);
  const { tuning = [], other = [] } = Object.groupBy(
    Object.entries(settings),
    ([key]) => (isSettingName(key) ? "tuning" : "other"),
  );
  const result = settingsSchema.safeParse(Object.fromEntries(other));
  if (!result.success) throw new Error(z.prettifyError(result.error));
  const tuned = tuningSchema.safeParse(Object.fromEntries(tuning));
  if (!tuned.success) throw new Error(z.prettifyError(tuned.error));
  checkSettings(asVariables(tuned.data));
  return {
    name,
    instructions,
    ...result.data,
    ...(tuning.length > 0 && { settings: tuned.data }),
  };
}

/** Reads the Markdown files in a folder. One that fails does not stop the rest. */
export async function readMarkdownFiles<T>(
  folder: string,
  kind: string,
  parse: (name: string, text: string) => T,
): Promise<{ items: T[]; problems: string[] }> {
  const items: T[] = [];
  const problems: string[] = [];
  const files = await readdir(folder).catch((error) => {
    if (errorCode(error) !== "ENOENT") problems.push(errorMessage(error));
    return [];
  });
  for (const file of files.filter((name) => name.endsWith(".md")).sort()) {
    try {
      if (!FILE_NAME.test(file))
        throw new Error("use only a-z, 0-9 and - in its file name");
      const text = await Bun.file(join(folder, file)).text();
      items.push(parse(basename(file, ".md"), text));
    } catch (error) {
      problems.push(`${kind} file ${file} was skipped: ${errorMessage(error)}`);
    }
  }
  return { items, problems };
}

export type LoadedAgents = {
  agents: Map<string, Agent>;
  /** Files that could not be used, and why. */
  problems: string[];
};

/** The built-in agents and the user's own, which replace built-in ones by name. */
export async function loadAgents(
  folder: string,
  fromPlugins: Agent[] = [],
): Promise<LoadedAgents> {
  const { items, problems } = await readMarkdownFiles(
    folder,
    "Agent",
    parseAgent,
  );
  const all = [...BUILT_IN_AGENTS, ...fromPlugins, ...items];
  return { agents: new Map(all.map((agent) => [agent.name, agent])), problems };
}
