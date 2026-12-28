import { z } from "zod";
import { commonWords, rank, type Ranked } from "../matching";
import { profileOf } from "../model/profile";
import { oneLine } from "../one-line";
import type { HarnessConfig } from "../types";
import { defineTool, nonEmptyText, type Tool } from "./tool";
import { Toolbox } from "./toolbox";

export const FIND_TOOLS = "find_tools";

/** With less than this, sending all costs less than looking for the right ones. */
const MAX_WINDOW_SHARE = 0.1;
const CHARS_PER_TOKEN = 4;
const MAX_FOUND = 5;
/**
 * A message brings a tool with it if they share this many words, or one and the
 * name of the server. One alone, such as "function", is in every other message.
 */
const MIN_WORDS = 2;
const MIN_SHARE_OF_BEST = 0.4;
/**
 * New tools make the provider read the whole conversation again. Above this size
 * (about 10,000 tokens) that costs too much to do it on a guess.
 */
const MAX_GUESS_CHARS = 40_000;
/** About 1,000 tokens: enough for the names of some 250 tools. */
const MAX_NAMES_CHARS = 4_000;
const MAX_ABOUT_CHARS = 200;

/** Unlike for skills, verbs count here: they tell the tools of a server apart. */
const COMMON =
  commonWords(`a about all also an and any are as at be been but by can could did do does for from had
  has have here how i if in into is it its just let me my need no not now of on or our out please should
  so some than that the their them then there these they this those through to tool up us use user using
  want was we were what when where which who why will with would you your`);

const sizeOf = (tools: Tool[]): number =>
  JSON.stringify(tools.map(({ definition }) => definition)).length;

/** "github" for a tool of the MCP server or plugin with this name. */
const sourceOf = ({ group = "" }: Tool): string =>
  group.slice(group.indexOf(":") + 1);

const shortName = (tool: Tool): string =>
  tool.definition.name.replace(`${sourceOf(tool)}__`, "");

const isNamed = (source: string, message: string): boolean =>
  new RegExp(`\\b${RegExp.escape(source)}\\b`, "i").test(message);

/** Which tools there are: all names, or how many if that would be too long. */
function overview(tools: Tool[]): string {
  const sources = [...Map.groupBy(tools, sourceOf)];
  const list = sources
    .map(([source, own]) => `- ${source}: ${own.map(shortName).join(", ")}`)
    .join("\n");
  return list.length <= MAX_NAMES_CHARS
    ? list
    : oneLine(
        sources
          .map(([source, own]) => `${source} (${own.length} tools)`)
          .join(", "),
        MAX_NAMES_CHARS,
      );
}

/** The tools that fit a text, the best first. */
function bestFor(text: string, tools: Tool[]): Ranked<{ tool: Tool }>[] {
  const items = tools.map((tool) => ({
    tool,
    name: tool.definition.name,
    description: [
      tool.definition.description,
      ...Object.keys(tool.definition.inputSchema.properties ?? {}),
    ]
      .join(" ")
      // The words in names such as `issueNumber`.
      .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2"),
  }));
  return rank(text, items, COMMON).filter(({ score }) => score > 0);
}

/**
 * Sends the tools of MCP servers and plugins only when they are needed, if there
 * are many. The others can be called as well, and need the same approval.
 */
export class ToolLoader {
  /** By name, in the order in which they came. */
  private readonly loaded: Set<string>;
  private readonly views = new WeakMap<Toolbox, Toolbox>();

  /** `used`: tools that the conversation has used already. */
  constructor(used: Iterable<string> = []) {
    this.loaded = new Set(used);
  }

  /** The same tools, but with `definitions` that only has what to send now. */
  view(tools: Toolbox, config: HarnessConfig): Toolbox {
    const known = this.views.get(tools);
    if (known) return known;
    const external = tools.tools.filter(({ isExternal }) => isExternal);
    const maxChars =
      profileOf(config).contextTokens * MAX_WINDOW_SHARE * CHARS_PER_TOKEN;
    if (
      external.length <= config.maxVisibleTools &&
      sizeOf(external) <= maxChars
    )
      return tools;

    const always = [
      ...tools.tools.filter(({ isExternal }) => !isExternal),
      this.findTool(external),
    ];
    const byName = new Map(
      external.map((tool) => [tool.definition.name, tool]),
    );
    const most = Math.max(MAX_FOUND, config.maxVisibleTools);
    const view = new Toolbox([...always, ...external], {
      // New ones go at the end, so what is before them stays the same.
      shown: () => [
        ...always,
        ...[...this.loaded]
          .flatMap((name) => byName.get(name) ?? [])
          .slice(-most),
      ],
      onCall: (name) => {
        if (byName.has(name)) this.loaded.add(name);
      },
    });
    this.views.set(tools, view);
    return view;
  }

  /** Loads what a message seems to need, so that the model need not ask for it. */
  loadFor(message: string, view: Toolbox, historyChars: number): string[] {
    if (!view.find(FIND_TOOLS) || historyChars > MAX_GUESS_CHARS) return [];
    const external = view.tools.filter(({ isExternal }) => isExternal);
    const found = bestFor(message, external);
    const best = found[0]?.score ?? 0;
    const names = found
      .filter(
        ({ item, score, words }) =>
          score >= best * MIN_SHARE_OF_BEST &&
          (words >= MIN_WORDS || isNamed(sourceOf(item.tool), message)),
      )
      .slice(0, MAX_FOUND)
      .map(({ item }) => item.tool.definition.name)
      .filter((name) => !this.loaded.has(name));
    for (const name of names) this.loaded.add(name);
    return names;
  }

  private findTool(external: Tool[]): Tool {
    const list = overview(external);
    return defineTool({
      name: FIND_TOOLS,
      description: `Get more tools, from MCP servers and plugins. Use it before you say that you cannot do something, or do it in a roundabout way. The tools that it finds can be called from the next step on.\nThere are:\n${list}`,
      input: z.object({
        query: nonEmptyText(
          "What the tool should do, such as 'create github issue', or names of tools separated by commas",
        ),
      }),
      readOnly: true,
      run: async ({ query }) => {
        const names = new Set(query.split(/[\s,]+/).filter(Boolean));
        const named = external.filter(
          (tool) =>
            names.has(tool.definition.name) || names.has(shortName(tool)),
        );
        const found =
          named.length > 0
            ? named
            : bestFor(query, external).map(({ item }) => item.tool);
        if (found.length === 0)
          throw new Error(
            `No tool fits '${oneLine(query, MAX_ABOUT_CHARS)}'. There are:\n${list}`,
          );
        const chosen = found.slice(0, MAX_FOUND);
        for (const { definition } of chosen) this.loaded.add(definition.name);
        return [
          "You can call these tools now:",
          ...chosen.map(
            ({ definition: { name, description } }) =>
              `- ${name}: ${oneLine(description, MAX_ABOUT_CHARS)}`,
          ),
        ].join("\n");
      },
    });
  }
}
