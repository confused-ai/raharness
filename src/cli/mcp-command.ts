import { errorMessage } from "../errors";
import type { McpServers } from "../mcp/servers";
import { mcpSettingsFile } from "../paths";
import type { View } from "./view";

const CHANGE = /^\/mcp\s+(login|logout|add|remove)(?:\s+(.*))?$/is;

/** These wait for a server or for the user, and can be stopped. */
export const isMcpChange = (input: string): boolean => CHANGE.test(input);

type Context = {
  servers: McpServers;
  view: Pick<View, "note" | "choose">;
  signal: AbortSignal;
  /** Not set for scripts, where the address is only shown. */
  openBrowser?: (address: string) => void;
};

const countTools = (count: number): string =>
  `${count} tool${count === 1 ? "" : "s"}`;

function outcome(name: string, servers: McpServers): string {
  const { tools, problem } = servers.stateOf(name);
  return problem ?? `${name} is connected, with ${countTools(tools)}.`;
}

async function login(name: string, context: Context): Promise<string> {
  const { servers, view, signal, openBrowser } = context;
  const waiting = servers.needSignIn;
  const chosen = name || (waiting.length === 1 ? waiting[0] : "");
  if (!chosen)
    return waiting.length > 0
      ? `Say where to sign in: /mcp login ${waiting.join(" or ")}`
      : "No server waits for you to sign in. To use another account, name the server: /mcp login <name>";
  await servers.signIn(
    chosen,
    (address) => {
      view.note(
        `Sign in to ${chosen} in your browser. If it does not open, go to:\n${address}\nCtrl-C stops waiting.`,
      );
      openBrowser?.(address);
    },
    signal,
  );
  return `Signed in. ${outcome(chosen, servers)}`;
}

async function logout(name: string, { servers }: Context): Promise<string> {
  if (!name) return "Say where to sign out: /mcp logout <name>";
  return (await servers.signOut(name))
    ? `Signed out of ${name} on this computer. To take the access back completely, remove Raharness in your account there.`
    : `You are not signed in to ${name}.`;
}

async function add(argument: string, context: Context): Promise<string> {
  const { servers } = context;
  const [name, url, ...rest] = argument.split(/\s+/);
  if (!name || !url || rest.length > 0 || !/^https?:\/\//i.test(url))
    return `Say a name and the address of the server, for example: /mcp add notion https://mcp.notion.com/mcp\nServers that are programs go into ${mcpSettingsFile()}.`;
  await servers.add(name, url);
  if (!servers.needSignIn.includes(name))
    return `Added ${name}. ${outcome(name, servers)}`;
  const result = await login(name, context).catch(
    (error: unknown) =>
      `${errorMessage(error)}\nTry again with /mcp login ${name}`,
  );
  return `Added ${name}. ${result}`;
}

async function remove(name: string, context: Context): Promise<string> {
  const { servers, view, signal } = context;
  // Throws if there is no such server.
  servers.stateOf(name);
  const answer = await view.choose(
    `Remove the server ${name}, with its settings and your sign-in?`,
    ["Yes, remove it", "No"],
    signal,
  );
  if (answer?.choice !== 0) return "Nothing was removed.";
  await servers.remove(name);
  return `Removed ${name}.`;
}

const ACTIONS = { login, logout, add, remove };

export async function changeMcp(
  input: string,
  context: Context,
): Promise<string> {
  const [, action, argument = ""] = CHANGE.exec(input) ?? [];
  try {
    return await ACTIONS[action.toLowerCase() as keyof typeof ACTIONS](
      argument.trim(),
      context,
    );
  } catch (error) {
    return context.signal.aborted ? "Stopped." : errorMessage(error);
  }
}

/** Runs /mcp and /mcp refresh. Undefined for other input. */
export function mcpCommand(
  input: string,
  servers: McpServers,
): string | undefined {
  const text = input.trim().toLowerCase().replace(/\s+/g, " ");
  if (text === "/mcp refresh") {
    servers.forgetTools();
    return "All MCP servers are asked for their tools again when the harness starts next.";
  }
  if (text !== "/mcp") return undefined;
  return (
    [...servers.describe(), ...servers.problems].join("\n") ||
    `No MCP servers yet. Add one with /mcp add <name> <address>, or in ${mcpSettingsFile()}.`
  );
}
