import type { CallToolResult, ListToolsResult, MCPClient } from "@ai-sdk/mcp";
import { hideSecrets } from "../secrets";
import { limitOutput } from "../tools/output";
import { sortedJson } from "../sorted-json";
import {
  asInputObject,
  FRESH,
  type Tool,
  type ToolDefinition,
} from "../tools/tool";
import { matchesPattern } from "../tools/toolbox";

const MAX_NAME_CHARS = 64;

/** It comes from outside, and is sent with every request. */
const MAX_DESCRIPTION_CHARS = 2_000;

const limited = (text: string): string =>
  text.length > MAX_DESCRIPTION_CHARS
    ? `${text.slice(0, MAX_DESCRIPTION_CHARS - 1).toWellFormed()}…`
    : text;

export type McpToolInfo = ListToolsResult["tools"][number];
export type CallMcpTool = MCPClient["callTool"];

/** Providers accept few characters in names. A changed name must stay unique. */
export function toolName(server: string, tool: string): string {
  const name = `${server}__${tool}`;
  const accepted = name.replace(/[^\w-]/g, "_");
  if (accepted === name && name.length <= MAX_NAME_CHARS) return name;
  const hash = Bun.hash.crc32(name).toString(16).padStart(8, "0");
  return `${accepted.slice(0, MAX_NAME_CHARS - hash.length - 1)}_${hash}`;
}

/** The parts of a result that a model can read. */
export function resultText(result: CallToolResult): string {
  if (!Array.isArray(result.content))
    return JSON.stringify("toolResult" in result ? result.toolResult : result);
  return result.content
    .map((part) => {
      if (part.type === "text") return part.text;
      if (part.type === "resource" && "text" in part.resource)
        return part.resource.text;
      if (part.type === "resource_link") return `${part.name}: ${part.uri}`;
      return `[${part.type} not shown]`;
    })
    .join("\n");
}

/** For how many minutes results of tools are used again, by name or pattern. */
type McpReuse = { minutes: Record<string, number>; conditions?: string };

/** Makes a tool of an MCP server usable like a built-in one. */
export function fromMcpTool(
  server: string,
  callTool: CallMcpTool,
  info: McpToolInfo,
  allow: string[],
  { minutes, conditions }: McpReuse = { minutes: {} },
): Tool {
  const isAllowed = allow.some((pattern) => matchesPattern(info.name, pattern));
  const hint = info.annotations?.readOnlyHint;
  const readOnly = hint ?? false;
  const inputSchema = info.inputSchema as ToolDefinition["inputSchema"];
  // The user can have named it by accident, with a pattern.
  const reuseMinutes =
    hint === false
      ? undefined
      : Object.entries(minutes).find(([pattern]) =>
          matchesPattern(info.name, pattern),
        )?.[1];
  // A tool can have an option of that name with another meaning.
  const hasFresh = reuseMinutes !== undefined && !inputSchema.properties?.fresh;
  const forServer = (rawInput: unknown): Record<string, unknown> => {
    const { fresh, ...input } = asInputObject(rawInput);
    return hasFresh || fresh === undefined ? input : { ...input, fresh };
  };
  return {
    definition: {
      name: toolName(server, info.name),
      description: limited(info.description ?? ""),
      inputSchema: hasFresh
        ? {
            ...inputSchema,
            properties: {
              ...inputSchema.properties,
              fresh: { type: "boolean", description: FRESH },
            },
          }
        : inputSchema,
    },
    // The server's own hint is good enough for deciding which agents get the tool
    // and what may run side by side, but not for skipping the user's approval.
    // Without it, the tool could do anything, just like a command.
    readOnly,
    volatile: true,
    effect: () => ({ kind: readOnly ? "none" : "run-command" }),
    approvalReason: async (rawInput) => {
      asInputObject(rawInput);
      return isAllowed
        ? undefined
        : `Runs outside the sandbox, on the MCP server '${server}'.`;
    },
    reuse: (rawInput) =>
      reuseMinutes === undefined
        ? undefined
        : {
            intent: sortedJson(forServer(rawInput)),
            scope: "workspace",
            dependsOn: "time",
            maxAgeMs: reuseMinutes * 60_000,
            conditions,
            isFresh: hasFresh && asInputObject(rawInput).fresh === true,
          },
    group: `mcp:${server}`,
    isExternal: true,
    run: async (rawInput, { timeoutMs, signal, maxOutputChars }) => {
      const result = await callTool({
        name: info.name,
        arguments: forServer(rawInput),
        options: { signal, timeout: timeoutMs },
      });
      const output = limitOutput(
        hideSecrets(resultText(result)),
        maxOutputChars,
      );
      if (result.isError) throw new Error(output || "The tool failed.");
      return output || "(no output)";
    },
  };
}
