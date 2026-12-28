import { parseSkillSource, type SkillSource } from "./source";

export type AddRequest = {
  /** The source as it was typed. */
  from: string;
  source: SkillSource;
  /** The skills to add. None: the user chooses. */
  names: string[];
};

/** `npx skills add ...`, as on skills.sh and in many READMEs. */
const SKILLS_CLI =
  /^(?:\$\s+)?(?:(?:npx|bunx|pnpx|(?:pnpm|yarn)\s+dlx)\s+(?:(?:-y|--yes)\s+)?)?skills(?:@[\w.-]+)?\s+(?:add|a|install|i)\s+/i;
const WORDS = /"([^"]*)"|'([^']*)'|(\S+)/g;
/** Options of that command that say where to put a skill, or to ask nothing. */
const IGNORED = /^(?:-[gyq]|--(?:global|yes|quiet|copy))$/;
const SKILLS_PAGE =
  /^(?:https?:\/\/)?(?:www\.)?skills\.sh\/([^/\s]+\/[^/\s?#]+)(?:\/([^/\s?#]+))?\/?(?:[?#]\S*)?$/i;
const FOLDER = /^(?:~|\.\.?)?(?:\/|$)/;
/** After an @: a version, and not the name of a skill. */
const VERSION = /^(?:v?\d+(?:\.\d+)+\S*|[\da-f]{40})$/i;

/** Reads owner/repository@skill, @version, #branch and pages of skills.sh. */
function parseFrom(from: string): AddRequest | undefined {
  if (FOLDER.test(from)) {
    const source = parseSkillSource(from);
    return source && { from, source, names: [] };
  }
  const [, repository, skill] = SKILLS_PAGE.exec(from) ?? [];
  const [, before, after] =
    /^(.+\/[^/@]+)@([^/@]+)$/.exec(repository ?? from) ?? [];
  const isVersion = after !== undefined && VERSION.test(after);
  const [, address, reference] =
    /^([^#]+)#(\w[\w./-]*)$/.exec(before ?? repository ?? from) ?? [];
  const branch = isVersion ? after : reference;
  const source = parseSkillSource(address ?? before ?? repository ?? from);
  if (!source) return undefined;
  const name = skill ?? (isVersion ? undefined : after);
  return {
    from,
    source: source.kind === "git" && branch ? { ...source, branch } : source,
    names: name ? [name] : [],
  };
}

/**
 * What to add: a source, and names of skills after it or after `--skill`.
 * Undefined if there is no source. Throws for an option that is not known.
 */
export function parseAddRequest(text: string): AddRequest | undefined {
  const names: string[] = [];
  const others: string[] = [];
  /** Where the values of the last option go. */
  let values: string[] | undefined;
  for (const [, double, single, plain] of text
    .replace(SKILLS_CLI, "")
    .matchAll(WORDS)) {
    const word = double ?? single ?? plain;
    if (!plain?.startsWith("-")) {
      (values ?? others).push(word);
      continue;
    }
    const [option, value] = plain.split(/=(.*)/s);
    if (IGNORED.test(plain)) values = undefined;
    else if (/^(?:-s|--skill)$/.test(option)) values = names;
    // This harness is the only one that the skill is for.
    else if (/^(?:-a|--agent)$/.test(option)) values = [];
    else throw new Error(`/skills add does not know the option ${option}.`);
    if (value) values?.push(value.replace(/^(["'])(.*)\1$/, "$2"));
  }
  const [from, ...more] = others;
  const request = from ? parseFrom(from) : undefined;
  return (
    request && {
      ...request,
      names: [...new Set([...request.names, ...more, ...names])],
    }
  );
}
