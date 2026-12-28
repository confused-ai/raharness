import { z } from "zod";
import { waitAtMost } from "../concurrency";
import { toolName } from "../mcp/tools";
import { hideSecrets } from "../secrets";
import { sortedJson } from "../sorted-json";
import { limitOutput } from "../tools/output";
import { defineTool, type Tool } from "../tools/tool";
import { matchesPattern } from "../tools/toolbox";
import type { PluginTool } from "./api";

/** Makes a plugin's tool usable like a built-in one, which it can never replace. */
export function fromPluginTool<Schema extends z.ZodObject>(
  plugin: string,
  {
    name,
    description,
    input,
    readOnly = false,
    reuseMinutes = 0,
    run,
  }: PluginTool<Schema>,
  allow: string[],
  /** What its results depend on, besides the input. */
  conditions?: string,
): Tool {
  const isAllowed = allow.some((pattern) => matchesPattern(name, pattern));
  const tool = defineTool({
    name: toolName(plugin, name),
    description,
    input,
    readOnly,
    volatile: true,
    effect: () => ({ kind: readOnly ? "none" : "run-command" }),
    approvalReason: () =>
      isAllowed
        ? undefined
        : `Runs outside the sandbox, in the plugin '${plugin}'.`,
    reuse:
      reuseMinutes > 0
        ? (given) => ({
            intent: sortedJson(given),
            scope: "workspace",
            dependsOn: "time",
            maxAgeMs: reuseMinutes * 60_000,
            conditions,
          })
        : undefined,
    group: `plugin:${plugin}`,
    run: async (given, { timeoutMs, signal, maxOutputChars }) => {
      const timeout = AbortSignal.timeout(timeoutMs);
      const output = await waitAtMost(
        timeoutMs,
        `The tool of the plugin '${plugin}'`,
        () =>
          run(given, {
            signal: AbortSignal.any(signal ? [signal, timeout] : [timeout]),
          }),
        signal,
      );
      const text =
        typeof output === "string" ? output : (JSON.stringify(output) ?? "");
      return limitOutput(hideSecrets(text), maxOutputChars) || "(no output)";
    },
  });
  return { ...tool, isExternal: true };
}
