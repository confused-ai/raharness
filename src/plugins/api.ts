import type { z } from "zod";
import type { LogDetails } from "../logger";

/** Raised only when a change would break existing plugins. */
export const PLUGIN_API_VERSION = 1;

/** A tool call, as plugins see it. `input` is a copy. */
export type PluginToolCall = {
  tool: string;
  input: unknown;
  /** The agent that makes the call. */
  agent: string;
};

/** What the user sends to an agent, or an agent to its helper. */
export type PluginTurn = {
  agent: string;
  /** The agent works for another agent, not for the user directly. */
  isHelper: boolean;
  message: string;
};

export type PluginResult = PluginToolCall & {
  output: string;
  failed: boolean;
};

/** What plugins can follow. They cannot change it, and nothing waits for them. */
export type PluginEvents = {
  /** A conversation is new or was opened again; then it has messages. */
  conversationStart: { conversation: string; messages: number };
  /** The user left it for another one, or the harness ends. */
  conversationEnd: { conversation: string; messages: number };
  /** Its earlier part was replaced by a summary; `byUser` if with /compact. */
  summarized: { conversation: string; messages: number; byUser: boolean };
  turnStart: PluginTurn;
  /** Has a reply, or the error that ended the turn. */
  turnEnd: {
    agent: string;
    isHelper: boolean;
    reply?: string;
    error?: string;
  };
  toolEnd: PluginResult;
};

/** Text says why a call may not run; `ask` why the user has to decide. */
export type GuardAnswer = string | { ask: string } | void;

/**
 * Decides whether a call may run. With `ask` the user is asked each time, also
 * about calls that run without asking otherwise. A guard that fails or takes too
 * long blocks the call.
 */
export type Guard = (
  call: PluginToolCall,
) => GuardAnswer | Promise<GuardAnswer>;

/** Returns what the agent should know along with a message, if there is something. */
export type ContextSource = (
  turn: PluginTurn,
) => string | void | Promise<string | void>;

/**
 * Returns what the model gets to see instead of a result, or nothing to leave it
 * as it is. If it fails or takes too long, the result is withheld.
 */
export type ResultFilter = (
  result: PluginResult,
) => string | void | Promise<string | void>;

export type PluginTool<Schema extends z.ZodObject = z.ZodObject> = {
  /** The model sees `<plugin>__<name>`. */
  name: string;
  description: string;
  input: Schema;
  /** Never changes anything. Default: false. */
  readOnly?: boolean;
  /**
   * For how many minutes a result takes the place of the same call, by any agent
   * in the same folder. Only for tools that change nothing. Default: 0, never.
   */
  reuseMinutes?: number;
  /** Returns what the model gets to see; anything but text becomes JSON. */
  run: (input: z.output<Schema>, context: { signal: AbortSignal }) => unknown;
};

/** Text is shown to the user; a prompt is sent to the agent. */
export type CommandResult = string | { prompt: string } | void;

export type PluginCommand = {
  /** The user types `/<plugin>:<name>`. */
  name: string;
  description: string;
  /** What to write after the name; in brackets if it can be left out. */
  argument?: string;
  run: (
    args: string,
    context: { signal: AbortSignal },
  ) => CommandResult | Promise<CommandResult>;
};

/** What a plugin's main file gets. Everything must be added before it returns. */
export type PluginApi = {
  /** The plugin's own `config` in raharness-plugins.json. */
  config: Record<string, unknown>;
  /** Where the plugin is installed. */
  folder: string;
  /** Describes the input of tools, and can check `config`. */
  z: typeof z;
  log: (message: string, details?: LogDetails) => void;
  addTool: <Schema extends z.ZodObject>(tool: PluginTool<Schema>) => void;
  addCommand: (command: PluginCommand) => void;
  addGuard: (guard: Guard) => void;
  addContext: (source: ContextSource) => void;
  addResultFilter: (filter: ResultFilter) => void;
  on: <Name extends keyof PluginEvents>(
    event: Name,
    handler: (details: PluginEvents[Name]) => void | Promise<void>,
  ) => void;
  onClose: (handler: () => void | Promise<void>) => void;
};

/** The default export of a plugin's main file. */
export type PluginSetup = (api: PluginApi) => void | Promise<void>;
