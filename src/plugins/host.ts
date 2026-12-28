import { waitAtMost } from "../concurrency";
import { errorMessage } from "../errors";
import { logEvent } from "../logger";
import { printable } from "../printable";
import { hideSecrets } from "../secrets";
import { limitOutput } from "../tools/output";
import type {
  CommandResult,
  GuardAnswer,
  PluginCommand,
  PluginEvents,
  PluginResult,
  PluginToolCall,
  PluginTurn,
} from "./api";
import { closePlugin, type LoadedPlugins, type Plugin } from "./load";

/** For all that the agent waits for: guards, context and changed results. */
const GUARD_TIMEOUT_MS = 5_000;
const HANDLER_TIMEOUT_MS = 5_000;
const COMMAND_TIMEOUT_MS = 60_000;
/** A plugin that keeps failing to follow along is not told about events any more. */
const MAX_FAILURES_IN_A_ROW = 3;
/** Of what all plugins together say along with a message. */
const MAX_CONTEXT_CHARS = 8_000;
const MAX_QUESTION_CHARS = 300;

type Followed = { done: Promise<void>; failures: number };

/** What the guards say about a call. Undefined: none objects. */
type GuardDecision =
  { blocked: string; plugin: string } | { ask: string } | undefined;

/** Throws if a guard returned something that it cannot mean. */
function checkedAnswer(answer: GuardAnswer): GuardAnswer {
  if (answer === undefined || typeof answer === "string") return answer;
  if (typeof answer === "object" && typeof answer?.ask === "string")
    return { ask: answer.ask };
  throw new Error("Its check returned something other than text or { ask }.");
}

function checkedText(text: string | void): string | undefined {
  if (typeof text === "string") return text;
  if (text === undefined) return undefined;
  throw new Error("It returned something other than text.");
}

/** The plugins in use. Whatever one of them does wrong stays its own problem. */
export class PluginHost {
  private readonly followed = new Map<Plugin, Followed>();
  /** Plugins whose context failed, so that the user is told only once. */
  private readonly withoutContext = new Set<Plugin>();

  constructor(
    private loaded: LoadedPlugins = {
      plugins: [],
      unused: [],
      problems: [],
    },
    private readonly warn: (problem: string) => void = () => undefined,
    private readonly timeoutMs = GUARD_TIMEOUT_MS,
  ) {}

  get plugins(): Plugin[] {
    return this.loaded.plugins;
  }

  /** Installed, but not enabled. */
  get unused(): string[] {
    return this.loaded.unused;
  }

  get commands(): PluginCommand[] {
    return this.plugins.flatMap(({ commands }) => commands);
  }

  /** Uses other plugins from now on, and closes those that it had. */
  async replace(loaded: LoadedPlugins): Promise<void> {
    const { plugins } = this;
    this.loaded = loaded;
    await this.closeAll(plugins);
  }

  /**
   * Whether a call may run. A guard that does not work blocks the call: it may be
   * there for a reason. All are asked, as one that blocks counts for more than
   * one that wants the user to decide.
   */
  async check(call: PluginToolCall): Promise<GuardDecision> {
    const questions: string[] = [];
    for (const { name, guards } of this.plugins)
      for (const guard of guards) {
        let reason: string;
        try {
          const answer = checkedAnswer(
            await waitAtMost(this.timeoutMs, "Its check", () =>
              guard(structuredClone(call)),
            ),
          );
          if (answer === undefined) continue;
          if (typeof answer === "object") {
            const why = printable(answer.ask, MAX_QUESTION_CHARS);
            questions.push(`Asked by the plugin '${name}'${why && `: ${why}`}`);
            continue;
          }
          reason = answer;
        } catch (error) {
          reason = `its check failed. ${errorMessage(error)}`;
          logEvent("error", "plugin.guard_failed", name, {
            tool: call.tool,
            error: errorMessage(error),
          });
        }
        logEvent("warn", "plugin.blocked", name, {
          tool: call.tool,
          agent: call.agent,
        });
        return {
          blocked: `Blocked by the plugin '${name}': ${reason || "not allowed."}`,
          plugin: name,
        };
      }
    return questions.length > 0 ? { ask: questions.join(" ") } : undefined;
  }

  /** What the plugins want the agent to know along with a message. */
  async contextFor(
    turn: PluginTurn,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    const texts = await Promise.all(
      this.plugins.flatMap((plugin) =>
        plugin.contexts.map(async (source) => {
          try {
            const text = checkedText(
              await waitAtMost(
                this.timeoutMs,
                "Its context",
                () => source(structuredClone(turn)),
                signal,
              ),
            )?.trim();
            return text ? [`${plugin.name}: ${text}`] : [];
          } catch (error) {
            if (!signal?.aborted)
              this.contextFailed(plugin, errorMessage(error));
            return [];
          }
        }),
      ),
    );
    const all = texts.flat().join("\n\n");
    return all ? limitOutput(hideSecrets(all), MAX_CONTEXT_CHARS) : undefined;
  }

  /**
   * What the model gets to see of a result, or undefined if no plugin changes it.
   * A filter that does not work withholds the result: it may have to take
   * something out that nobody else may see.
   */
  async changeResult(
    result: PluginResult,
  ): Promise<{ output: string; by: string[] } | undefined> {
    let { output } = result;
    const by: string[] = [];
    for (const { name, filters } of this.plugins)
      for (const filter of filters)
        try {
          const changed = checkedText(
            await waitAtMost(this.timeoutMs, "Its filter", () =>
              filter(structuredClone({ ...result, output })),
            ),
          );
          if (changed === undefined || changed === output) continue;
          output = changed;
          if (!by.includes(name)) by.push(name);
        } catch (error) {
          const reason = errorMessage(error);
          logEvent("error", "plugin.filter_failed", name, {
            tool: result.tool,
            error: reason,
          });
          return {
            output: `Withheld: the plugin '${name}' could not look at this result. ${reason} Do not send the call again because of that: tell the user.`,
            by: [name],
          };
        }
    return by.length > 0 ? { output, by } : undefined;
  }

  /** Tells the plugins, each in the order of events, without waiting for them. */
  emit<Name extends keyof PluginEvents>(
    event: Name,
    details: PluginEvents[Name],
  ): void {
    for (const plugin of this.plugins)
      for (const { event: wanted, handler } of plugin.handlers) {
        if (wanted !== event) continue;
        const copy = structuredClone(details);
        const state = this.stateOf(plugin);
        state.done = state.done.then(() =>
          this.follow(plugin, state, event, () => handler(copy as never)),
        );
      }
  }

  /**
   * Runs `/<plugin>:<name>`. Undefined if there is no such command. Failures are
   * returned as text for the user.
   */
  async runCommand(
    input: string,
    signal: AbortSignal,
  ): Promise<Exclude<CommandResult, void> | undefined> {
    const [, name, args = ""] = /^(\/\S+)(?:\s+([\s\S]*))?$/.exec(input) ?? [];
    const command = this.commands.find(
      (each) => each.name === name?.toLowerCase(),
    );
    if (!command) return undefined;
    try {
      const timeout = AbortSignal.timeout(COMMAND_TIMEOUT_MS);
      const result = await waitAtMost(
        COMMAND_TIMEOUT_MS,
        command.name,
        () =>
          command.run(args.trim(), {
            signal: AbortSignal.any([signal, timeout]),
          }),
        signal,
      );
      if (typeof result === "string") return result;
      return typeof result?.prompt === "string" && result.prompt.trim()
        ? { prompt: result.prompt }
        : "Done.";
    } catch (error) {
      return `${command.name} failed: ${errorMessage(error)}`;
    }
  }

  /** What /plugins shows. */
  describe(): string {
    const { plugins, unused, problems } = this.loaded;
    const count = (amount: number, what: string): string[] =>
      amount > 0 ? [`${amount} ${what}${amount === 1 ? "" : "s"}`] : [];
    const lines = plugins.map((plugin) => {
      const { name, manifest } = plugin;
      const parts = [
        ...count(plugin.tools.length, "tool"),
        ...count(plugin.commands.length, "command"),
        ...count(plugin.agents.length, "agent"),
        ...count(plugin.skills.length, "skill"),
        ...count(Object.keys(plugin.servers).length, "MCP server"),
        ...count(plugin.guards.length, "guard"),
        ...count(plugin.contexts.length, "context source"),
        ...count(plugin.filters.length, "result filter"),
      ];
      return `${name} ${manifest.version} - ${manifest.description}${parts.length ? ` (${parts.join(", ")})` : ""}`;
    });
    return (
      [
        ...lines,
        ...problems,
        ...unused.map(
          (name) =>
            `${name} is installed, but not enabled in raharness-plugins.json.`,
        ),
      ].join("\n") || "No plugins are installed."
    );
  }

  /** Waits a moment for what plugins still do, then lets them clean up. */
  async close(): Promise<void> {
    await this.closeAll(this.plugins);
  }

  private async closeAll(plugins: Plugin[]): Promise<void> {
    await Promise.all(
      plugins.map(async (plugin) => {
        await waitAtMost(
          HANDLER_TIMEOUT_MS,
          "Finishing",
          () => this.followed.get(plugin)?.done,
        ).catch(() => undefined);
        await closePlugin(plugin);
        this.followed.delete(plugin);
      }),
    );
  }

  /** The agent can work without it, so the user is only told. */
  private contextFailed(plugin: Plugin, reason: string): void {
    logEvent("warn", "plugin.context_failed", plugin.name, { error: reason });
    if (this.withoutContext.has(plugin)) return;
    this.withoutContext.add(plugin);
    this.warn(
      `Plugin '${plugin.name}' could not add what the agent should know. ${reason}`,
    );
  }

  private stateOf(plugin: Plugin): Followed {
    let state = this.followed.get(plugin);
    if (!state) {
      state = { done: Promise.resolve(), failures: 0 };
      this.followed.set(plugin, state);
    }
    return state;
  }

  private async follow(
    { name }: Plugin,
    state: Followed,
    event: string,
    handler: () => void | Promise<void>,
  ): Promise<void> {
    if (state.failures >= MAX_FAILURES_IN_A_ROW) return;
    try {
      await waitAtMost(this.timeoutMs, `Its ${event} handler`, handler);
      state.failures = 0;
    } catch (error) {
      state.failures++;
      logEvent("warn", "plugin.handler_failed", name, {
        event,
        error: errorMessage(error),
      });
      if (state.failures === MAX_FAILURES_IN_A_ROW)
        this.warn(
          `Plugin '${name}' failed ${MAX_FAILURES_IN_A_ROW} times in a row and gets no more events until /plugins reload or the next start. Its tools and guards still work. ${errorMessage(error)}`,
        );
    }
  }
}
