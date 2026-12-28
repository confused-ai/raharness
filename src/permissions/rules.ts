import { realpath } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { z } from "zod";
import { matchesPattern } from "../tools/toolbox";
import { realPathOf } from "../tools/workspace-paths";
import type { ToolUseBlock } from "../types";
import { isPlainlyStarting, seemsToRun } from "./command-words";
import { sitesOf } from "./sites";

/** Tools with a path that a rule can name. */
const FILE_TOOLS = [
  "read_file",
  "write_file",
  "edit_file",
  "create_document",
  "create_media",
];

/** Only the user can approve these, so a rule for many tools does not allow them. */
export const USER_DECIDES = new Set([
  // Files that may hold secrets, and facts for all later conversations.
  "read_file",
  "remember",
  "forget",
  // It goes on when nobody looks.
  "schedule_task",
  // What others see, in the user's name.
  "git_push",
  "create_pull_request",
  // It costs money each time.
  "create_media",
]);

const RELATIVE_PATH = /^(?![!/~\\]|\.\.?(?:\/|$))/;

/** Which tools the parts of a rule are about. */
const ONLY_FOR = {
  path: FILE_TOOLS,
  starts: ["run_command"],
  localhost: ["run_command"],
  site: ["fetch_url", "use_browser", "run_command"],
};
const PARTS = Object.keys(ONLY_FOR) as (keyof typeof ONLY_FOR)[];

const ruleSchema = z
  .strictObject({
    /** A tool's name, in which `*` stands for any characters. */
    tool: z.string().min(1),
    /** Files in the workspace, such as "migrations/**". */
    path: z
      .string()
      .regex(RELATIVE_PATH, "must be a path in the project, such as src/**")
      .min(1)
      .optional(),
    /** The words that a command begins with. */
    starts: z.string().min(1).array().min(1).optional(),
    /** Commands that may reach programs on this computer. */
    localhost: z.literal(true).optional(),
    /** The name of a website, in which `*` stands for any characters. */
    site: z
      .string()
      .regex(/^[^/:\s]+$/, "must be a name such as example.com")
      .optional(),
    /** What the model and the user are told. */
    why: z.string().min(1).max(500).optional(),
  })
  // A rule that can never have an effect is a mistake that nobody would notice.
  .superRefine((rule, context) => {
    for (const part of PARTS)
      if (
        rule[part] !== undefined &&
        !ONLY_FOR[part].some((tool) => matchesPattern(tool, rule.tool))
      )
        context.addIssue({
          code: "custom",
          path: [part],
          message: `works only for ${ONLY_FOR[part].join(", ")}`,
        });
  });

export type Rule = z.output<typeof ruleSchema>;

const rules = ruleSchema.array().default([]);
const rulesSchema = z.strictObject({ deny: rules, ask: rules, allow: rules });

/** In the order in which they are checked. */
export const DECISIONS = ["deny", "ask", "allow"] as const;
export type Decision = (typeof DECISIONS)[number];

export type RuleSet = { source: string } & Record<Decision, Rule[]>;
export type FoundRule = { rule: Rule; source: string };

export function parseRules(source: string, text: string): RuleSet {
  const result = rulesSchema.safeParse(JSON.parse(text));
  if (!result.success) throw new Error(z.prettifyError(result.error));
  return { source, ...result.data };
}

export function describeRule({
  tool,
  path,
  starts,
  localhost,
  site,
}: Rule): string {
  return [
    tool,
    path && `path ${path}`,
    starts && `starts with "${starts.join(" ")}"`,
    localhost && "localhost",
    site && `site ${site}`,
  ]
    .filter(Boolean)
    .join(", ");
}

/** A path as a rule writes it: as it was given, and where links lead to. */
async function pathsInWorkspace(input: string): Promise<string[]> {
  const root = await realpath(process.cwd());
  const target = resolve(root, input);
  return [target, await realPathOf(target)].map((path) =>
    relative(root, path).split(sep).join("/").normalize(),
  );
}

async function matchesPath(
  input: unknown,
  pattern: string,
  isAllow: boolean,
): Promise<boolean> {
  if (typeof input !== "string") return false;
  // The case of a name makes no difference on macOS.
  const comparable = (text: string): string =>
    isAllow ? text : text.toLowerCase();
  const plain = comparable(pattern.normalize()).replace(/\/+$/, "");
  const globs = [new Bun.Glob(plain)];
  // The name of a folder stands for all that is in it.
  if (!/[*?[{\\]/.test(plain)) globs.push(new Bun.Glob(`${plain}/**`));
  const fits = (path: string): boolean =>
    globs.some((glob) => glob.match(comparable(path)));
  const paths = await pathsInWorkspace(input);
  return isAllow ? paths.every(fits) : paths.some(fits);
}

/** Whether a name fits. A rule that forbids a site is about all below it, too. */
const isSite = (host: string, site: string, isAllow: boolean): boolean => {
  const wanted = site.toLowerCase();
  return (
    matchesPattern(host, wanted) ||
    (!isAllow && matchesPattern(host, `*.${wanted}`))
  );
};

function matchesCommand(
  input: Record<string, unknown>,
  { starts = [], ...rule }: Rule,
  isAllow: boolean,
): boolean {
  const { command, localhost } = input;
  if (typeof command !== "string") return false;
  if (rule.localhost && !localhost) return false;
  const sites = sitesOf(input);
  const isMeant = (site: string): boolean =>
    rule.site !== undefined && isSite(site.toLowerCase(), rule.site, isAllow);
  if (rule.site !== undefined && !sites.some(isMeant)) return false;
  // What a command may do besides has to be in the rule that allows it. One for
  // many tools and a site is about reading pages, not about sending files there.
  if (isAllow)
    return (
      (!localhost || !!rule.localhost) &&
      (sites.length === 0 ||
        (rule.tool === "run_command" && sites.every(isMeant))) &&
      isPlainlyStarting(command, starts)
    );
  return starts.length === 0 || seemsToRun(command, starts);
}

/** The website that a call is about. Without one, it stays on the open page. */
function siteOf({ name, input }: ToolUseBlock): string | undefined {
  const { action, url, site } = (input ?? {}) as Record<string, unknown>;
  const address =
    name === "fetch_url" || action === "open" ? String(url) : `https://${site}`;
  return name === "fetch_url" || name === "use_browser"
    ? URL.parse(address)?.hostname.replace(/\.$/, "")
    : undefined;
}

function matchesSite(
  call: ToolUseBlock,
  site: string,
  isAllow: boolean,
): boolean {
  const host = siteOf(call);
  return host !== undefined && isSite(host, site, isAllow);
}

/**
 * Whether a rule is about a call. In doubt, a rule that forbids something is,
 * and one that allows something is not.
 */
async function matches(
  rule: Rule,
  call: ToolUseBlock,
  isAllow: boolean,
): Promise<boolean> {
  const { name, input } = call;
  if (!matchesPattern(name, rule.tool)) return false;
  if (isAllow && USER_DECIDES.has(name) && rule.tool !== name) return false;
  const values = (input ?? {}) as Record<string, unknown>;
  if (rule.path !== undefined)
    return (
      FILE_TOOLS.includes(name) &&
      (await matchesPath(values.path, rule.path, isAllow))
    );
  if (name === "run_command") return matchesCommand(values, rule, isAllow);
  if (rule.site !== undefined) return matchesSite(call, rule.site, isAllow);
  return !rule.starts && !rule.localhost;
}

/** What the user and the project have decided in advance about tool calls. */
export class Rules {
  constructor(readonly sets: RuleSet[] = []) {}

  async find(
    decision: Decision,
    call: ToolUseBlock,
  ): Promise<FoundRule | undefined> {
    for (const { source, [decision]: rules } of this.sets)
      for (const rule of rules)
        if (await matches(rule, call, decision === "allow"))
          return { rule, source };
    return undefined;
  }

  /** Rules that can have no effect, probably because of a typing mistake. */
  unmatched(toolNames: string[]): string[] {
    return this.sets.flatMap((set) =>
      DECISIONS.flatMap((decision) => set[decision])
        .filter(({ tool }) => !toolNames.some((n) => matchesPattern(n, tool)))
        .map(({ tool }) => `No tool matches '${tool}' in ${set.source}.`),
    );
  }
}
