import { lstat } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

const MAX_BYTES = 100_000;

type Rule = {
  /** The folder of the .gitignore. */
  base: string;
  glob: Bun.Glob;
  /** Starts with "!": takes back what an earlier line ignored. */
  keeps: boolean;
  onlyFolders: boolean;
};

function parseRule(base: string, line: string): Rule | undefined {
  // Spaces at the end only count after a backslash. Tried once for each run of
  // spaces: the file comes with the project, and could be made to take minutes.
  let text = line
    .replace(/\r$/, "")
    .replace(/(?:(?<![\\ \t])|(?<=\\[ \t]))[ \t]+$/, "");
  if (!text || text.startsWith("#")) return undefined;
  const keeps = text.startsWith("!");
  if (keeps) text = text.slice(1);
  const onlyFolders = text.endsWith("/");
  if (onlyFolders) text = text.slice(0, -1);
  if (!text) return undefined;
  // With a slash it is a path from here, without one a name at any depth.
  const pattern = text.includes("/")
    ? text.replace(/^\//, "")
    : `**/${text.replace(/\*{2,}/g, "*")}`;
  // Git knows no {a,b}, and a "!" here is part of the name.
  const glob = new Bun.Glob(
    pattern.replace(/(?<!\\)[{}]/g, "\\$&").replace(/^!/, "\\!"),
  );
  return { base, glob, keeps, onlyFolders };
}

/**
 * What the .gitignore files say. Git itself is not asked: it can run programs
 * that the settings of a repository name.
 */
export class IgnoreRules {
  private constructor(private readonly rules: Rule[]) {}

  /** The rules for a folder in a repository, without those of the folder. */
  static async above(folder: string): Promise<IgnoreRules> {
    const none = new IgnoreRules([]);
    const parents: string[] = [];
    for (let at = folder; !(await exists(join(at, ".git"))); at = dirname(at)) {
      if (at === dirname(at)) return none;
      parents.unshift(dirname(at));
    }
    let rules = none;
    for (const [index, parent] of parents.entries()) {
      rules = await rules.in(parent);
      // Who asks for an ignored folder wants to see what is in it.
      if (rules.ignores(parents[index + 1] ?? folder, true)) return none;
    }
    return rules;
  }

  /** With those of the folder, which count more. */
  async in(folder: string): Promise<IgnoreRules> {
    const path = join(folder, ".gitignore");
    const info = await lstat(path).catch(() => undefined);
    if (!info?.isFile() || info.size > MAX_BYTES) return this;
    const text = await Bun.file(path)
      .text()
      .catch(() => "");
    const own = text
      .split("\n")
      .map((line) => parseRule(folder, line))
      .filter((rule) => rule !== undefined);
    return new IgnoreRules([...this.rules, ...own]);
  }

  ignores(path: string, isFolder: boolean): boolean {
    const last = this.rules.findLast(
      ({ base, glob, onlyFolders }) =>
        (isFolder || !onlyFolders) && glob.match(relative(base, path)),
    );
    return last !== undefined && !last.keeps;
  }
}

const exists = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false,
  );
