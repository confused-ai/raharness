import { toolsFor, type Agent } from "../agents/agent";
import { GENERAL_AGENT } from "../agents/built-in";
import { loadConfig } from "../config";
import { errorMessage } from "../errors";
import { Toolbox } from "../tools";
import type { Tool } from "../tools/tool";
import {
  asVariables,
  readVariable,
  SETTING_NAMES,
  settingInfo,
  variableOf,
  type Environment,
  type SettingName,
} from "../settings";
import type { HarnessConfig } from "../types";
import type { Choice } from "./commands";
import { describeStatus } from "./view";

export type ActiveAgent = {
  agent: Agent;
  config: HarnessConfig;
  tools: Toolbox;
  /** Tool names in its settings that no tool has. */
  unmatched: string[];
};

type Settings = Partial<Record<SettingName, string>>;

/**
 * Which agent answers, with which model and settings, and the commands to list
 * and switch agents. What is changed here lasts until the harness ends.
 */
export class AgentChoice {
  active: ActiveAgent;
  private changed: Settings = {};
  /** By agent; undefined stands for all agents that have no model of their own. */
  private models = new Map<string | undefined, string>();
  private readonly warned = new Set<string>();

  /** Throws if the agent does not exist, or its model is not set up. */
  constructor(
    private agents: Map<string, Agent>,
    private allTools: Tool[],
    private readonly onSwitch: () => void,
    name: string = GENERAL_AGENT.name,
  ) {
    this.active = this.prepare(name);
  }

  describe(): string {
    const { agent, config, tools, unmatched } = this.active;
    const missing = unmatched.length
      ? `\nNo tool matches: ${unmatched.join(", ")}`
      : "";
    return (
      describeStatus({
        agent: agent.name,
        model: config.model,
        tools: tools.definitions.length,
      }) + missing
    );
  }

  /** Of all tools, also those that this agent does not have. */
  get toolNames(): string[] {
    return this.allTools.map(({ definition }) => definition.name);
  }

  /** Other tools are there from now on, for example after signing in somewhere. */
  useTools(tools: Tool[]): void {
    this.allTools = tools;
    this.active = this.prepare(this.active.agent.name);
  }

  /**
   * Other agents and tools are there from now on. If the active agent cannot be
   * used any more, the general one takes over, and this returns why.
   */
  useAgents(agents: Map<string, Agent>, tools: Tool[]): string | undefined {
    this.agents = agents;
    try {
      this.useTools(tools);
      return undefined;
    } catch (error) {
      const before = this.active.agent;
      try {
        this.active = this.prepare(GENERAL_AGENT.name);
      } catch {
        // Its model may not be set up. The one that answered until now works.
        this.active = this.prepareAgent(before);
        return `The ${before.name} agent stays as it was. ${errorMessage(error)}`;
      }
      this.onSwitch();
      return `The ${GENERAL_AGENT.name} agent answers now. ${errorMessage(error)}`;
    }
  }

  choices(): Choice[] {
    return [...this.agents.values()].map(({ name, description }) => ({
      value: name,
      description,
    }));
  }

  /** Runs a slash command. Returns undefined if the input is not one of these. */
  command(input: string): string | undefined {
    const [command, name, ...rest] = input.split(/\s+/);
    if (rest.length > 0) return undefined;
    switch (command.toLowerCase()) {
      case "/agents":
        return this.list();
      case "/agent":
        return name ? this.switchTo(name.toLowerCase()) : this.describe();
      case "/tools":
        return (
          this.active.tools.definitions.map(({ name }) => name).join("\n") ||
          "This agent has no tools."
        );
      default:
        return undefined;
    }
  }

  /** Throws if the agent does not exist, or its model is not set up. */
  prepare(name: string): ActiveAgent {
    const agent = this.agents.get(name);
    if (!agent)
      throw new Error(
        `There is no agent '${name}'. Use one of: ${[...this.agents.keys()].join(", ")}.`,
      );
    return this.prepareAgent(agent);
  }

  private prepareAgent(agent: Agent): ActiveAgent {
    const { tools, unmatched } = toolsFor(agent, this.allTools);
    return {
      agent,
      config: loadConfig(this.environment(agent)),
      tools: new Toolbox(tools),
      unmatched,
    };
  }

  /** What a setting is now, and where that comes from. */
  setting(name: SettingName): { value?: string; source: string } {
    const { agent } = this.active;
    const inSession = this.changed[name];
    if (inSession !== undefined)
      return { value: inSession, source: "this session" };
    const ofAgent = agent.settings?.[name];
    if (ofAgent !== undefined)
      return { value: ofAgent, source: `${agent.name} agent` };
    const value = readVariable(Bun.env, variableOf(name));
    return value === undefined
      ? { source: "default" }
      : { value, source: "environment" };
  }

  /** Settings of the model that are not the default, for the status line. */
  changedModelSettings(): string[] {
    return SETTING_NAMES.slice(
      0,
      SETTING_NAMES.indexOf("max_agent_steps"),
    ).flatMap((name) => {
      const { value } = this.setting(name);
      const { fallback } = settingInfo(name).range ?? {};
      return value === undefined || value === String(fallback)
        ? []
        : [`${name} ${value}`];
    });
  }

  /** Throws, and changes nothing, if the settings cannot be used. */
  change(settings: Settings): void {
    const before = this.changed;
    this.changed = { ...before, ...settings };
    try {
      this.active = this.prepare(this.active.agent.name);
    } catch (error) {
      this.changed = before;
      throw error;
    }
  }

  resetSettings(): void {
    this.changed = {};
    this.active = this.prepare(this.active.agent.name);
  }

  /**
   * Uses another model for this agent, and for the others unless they have one
   * of their own. Undefined goes back to the one in the settings. Throws, and
   * changes nothing, if the model is not set up.
   */
  useModel(model: string | undefined): void {
    const { agent, config } = this.active;
    const before = this.models;
    this.models = new Map(before);
    const key = agent.model && agent.name;
    if (model) this.models.set(key, model);
    else this.models.delete(key);
    try {
      this.active = this.prepare(agent.name);
    } catch (error) {
      this.models = before;
      throw error;
    }
    const { provider, model: name } = this.active.config;
    if (provider !== config.provider || name !== config.model) this.onSwitch();
  }

  /** Models that are named somewhere in the settings. */
  knownModels(): Choice[] {
    const known = new Map<string, string>();
    const add = (model: string | undefined, from: string): void => {
      if (model && !known.has(model)) known.set(model, from);
    };
    add(readVariable(Bun.env, "AI_MODEL"), "AI_MODEL");
    for (const model of Bun.env.AI_MODELS?.split(",") ?? [])
      add(model.trim(), "AI_MODELS");
    for (const { name, model } of this.agents.values())
      add(model, `${name} agent`);
    for (const model of this.models.values()) add(model, "used before");
    return [...known].map(([value, description]) => ({ value, description }));
  }

  /** Whether a warning about a setting has not been shown yet. */
  isNewWarning(warning: string): boolean {
    if (this.warned.has(warning)) return false;
    this.warned.add(warning);
    return true;
  }

  private environment(agent: Agent): Environment {
    const model =
      this.models.get(agent.model && agent.name) ??
      agent.model ??
      Bun.env.AI_MODEL;
    return {
      ...Bun.env,
      ...asVariables({ ...agent.settings, ...this.changed }),
      AI_MODEL: model,
    };
  }

  private switchTo(name: string): string {
    try {
      this.active = this.prepare(name);
    } catch (error) {
      return errorMessage(error);
    }
    this.onSwitch();
    return this.describe();
  }

  private list(): string {
    return [...this.agents.values()]
      .map(({ name, description }) => {
        const current = name === this.active.agent.name ? " (current)" : "";
        return `${name}${current} - ${description}`;
      })
      .join("\n");
  }
}
