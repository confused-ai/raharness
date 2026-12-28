import type { Agent } from "../agents/agent";
import { matchesPattern } from "../tools/toolbox";
import type { SkillApprovals } from "./approvals";
import { assertUnchanged, type Skill } from "./load";
import { loadOwnSkills } from "./own";
import type { SkillRecords } from "./records";

type Sources = {
  builtIn?: Skill[];
  /** Their names have the name of the plugin in front, so none can clash. */
  fromPlugins?: Skill[];
  own?: Skill[];
  /** Where those are, to read them again. */
  ownFolder?: string;
  records?: SkillRecords;
  project?: Skill[];
  /** Without it, no skill of the project is used. */
  approvals?: SkillApprovals;
};

/** The skills that agents and the user can use here. */
export class SkillSet {
  private usable = new Map<string, Skill>();
  /** Those that the user has started. */
  private readonly started = new Set<string>();

  constructor(private readonly sources: Sources = {}) {
    this.update();
  }

  get all(): Skill[] {
    return [...this.usable.values()];
  }

  find(name: string): Skill | undefined {
    return this.usable.get(name);
  }

  /** Those that agents can choose. */
  get forAgents(): Skill[] {
    return this.all.filter(
      ({ name, onlyByUser }) => !onlyByUser || this.started.has(name),
    );
  }

  /** Those that one agent can choose, by the names in its settings. */
  forAgent({ skills: patterns }: Pick<Agent, "skills">): Skill[] {
    if (!patterns) return this.forAgents;
    return this.forAgents.filter(
      ({ name }) =>
        this.started.has(name) ||
        patterns.some((pattern) => matchesPattern(name, pattern)),
    );
  }

  /** The names in the settings of an agent that no skill has. */
  missingFor({ skills: patterns = [] }: Pick<Agent, "skills">): string[] {
    return patterns.filter(
      (pattern) => !this.all.some(({ name }) => matchesPattern(name, pattern)),
    );
  }

  /**
   * The skill that a message starts, as in "/review the last commit". With
   * "/skill review" it is found even if a command has the same name.
   */
  startedBy(message: string): Skill | undefined {
    const [, name] = /^\/(?:skill\s+)?(\S+)/i.exec(message) ?? [];
    const skill = name && this.find(name.toLowerCase());
    if (!skill) return undefined;
    this.started.add(skill.name);
    this.records?.used(skill);
    return skill;
  }

  /** Those with files whose folder a command names. */
  usedBy(command: string): Skill[] {
    // In a shell, spaces in a path can have a backslash before them.
    const text = command.replaceAll("\\", "");
    return this.all.filter(({ folder, files }) => {
      if (files.size === 0) return false;
      const parts = text.split(folder).slice(1);
      return parts.some((rest) => !/^[\w.-]/.test(rest));
    });
  }

  /** Throws if one of them is not as it was when it was loaded. */
  async check(skills: Skill[]): Promise<void> {
    await Promise.all(skills.map(assertUnchanged));
  }

  /** Skills of the project that are new or changed, so not used yet. */
  get waiting(): Skill[] {
    const { project = [], approvals } = this.sources;
    return project.filter((skill) => !approvals?.allows(skill));
  }

  /** Those that the user has added. */
  get own(): Skill[] {
    return this.sources.own ?? [];
  }

  get records(): SkillRecords | undefined {
    return this.sources.records;
  }

  get ownFolder(): string | undefined {
    return this.sources.ownFolder;
  }

  /** Reads the user's own skills again. Returns what is wrong with them. */
  async readOwn(): Promise<string[]> {
    if (!this.ownFolder) return [];
    const { skills, problems } = await loadOwnSkills(this.ownFolder);
    this.sources.own = skills;
    this.update();
    return problems;
  }

  /** The project's skills, read again: an agent may have written one. */
  setProject(project: Skill[]): void {
    this.sources.project = project;
    this.update();
  }

  /** Those of the plugins that are in use now. */
  setPlugins(fromPlugins: Skill[]): void {
    this.sources.fromPlugins = fromPlugins;
    this.update();
  }

  /** Allows all skills of the project as they are now, or none of them. */
  allowProject(isAllowed: boolean): void {
    const { project = [], approvals } = this.sources;
    approvals?.allowOnly(isAllowed ? project : []);
    this.update();
  }

  /** The later ones replace those before them: the user's own come last. */
  private update(): void {
    const { builtIn = [], fromPlugins = [], own = [] } = this.sources;
    const { project = [], approvals } = this.sources;
    const allowed = project.filter((skill) => approvals?.allows(skill));
    this.usable = new Map(
      [...builtIn, ...fromPlugins, ...allowed, ...own].map((skill) => [
        skill.name,
        skill,
      ]),
    );
  }
}
