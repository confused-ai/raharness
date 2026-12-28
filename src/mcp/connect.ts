import {
  createMCPClient,
  UnauthorizedError,
  type MCPClient,
} from "@ai-sdk/mcp";
import { StdioMCPTransport } from "@ai-sdk/mcp/mcp-stdio";
import { waitAtMost } from "../concurrency";
import { errorMessage } from "../errors";
import { logEvent } from "../logger";
import { outsidePath } from "../outside-programs";
import type { Tool } from "../tools/tool";
import { resolveServer, type McpServer } from "./settings";
import {
  SavedSignIn,
  SignInNeeded,
  usesSignIn,
  type SignIns,
} from "./sign-ins";
import type { ToolLists } from "./tool-lists";
import { fromMcpTool, type CallMcpTool, type McpToolInfo } from "./tools";

// The first start of a server can include a download.
const CONNECT_TIMEOUT_MS = 30_000;
const MAX_TOOL_PAGES = 50;

export type McpConnections = {
  tools: Tool[];
  /** Servers that could not be used, and why. */
  problems: string[];
  /** The names of those that need the user to sign in. */
  needSignIn: string[];
  /** One line for each server that can be used. */
  describe: () => string[];
  close: () => Promise<void>;
};

async function listTools(
  client: MCPClient,
  timeout: number,
): Promise<McpToolInfo[]> {
  const tools: McpToolInfo[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_TOOL_PAGES; page++) {
    const result = await client.listTools({
      params: { cursor },
      options: { timeout },
    });
    tools.push(...result.tools);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return tools;
}

async function connect(
  name: string,
  settings: McpServer,
  folder: string,
  timeout: number,
  signIns: SignIns | undefined,
): Promise<{ client: MCPClient; tools: McpToolInfo[] }> {
  const server = resolveServer(settings);
  const transport =
    "command" in server
      ? new StdioMCPTransport({
          command: server.command,
          args: server.args,
          // Not the workspace: `npx` would prefer a program found in there.
          cwd: folder,
          // Added to a few harmless variables; the harness's keys are not passed on.
          env: { PATH: outsidePath(), ...server.env },
          // Its messages would appear in the middle of the conversation.
          stderr: "ignore",
        })
      : {
          type: server.type,
          url: server.url,
          headers: server.headers,
          // Otherwise the headers, which can hold a key, could go elsewhere.
          redirect: "error" as const,
          ...(signIns &&
            usesSignIn(server) && {
              authProvider: new SavedSignIn(name, server, signIns),
            }),
        };
  let client: MCPClient | undefined;
  try {
    client = await createMCPClient({
      transport,
      clientName: "raharness",
      initializationOptions: { timeout },
      onUncaughtError: (error) =>
        logEvent("warn", "mcp.error", name, { error: errorMessage(error) }),
    });
    return { client, tools: await listTools(client, timeout) };
  } catch (error) {
    if (client) await client.close().catch(() => undefined);
    else if (transport instanceof StdioMCPTransport)
      await transport.close().catch(() => undefined);
    // Renewing worked, but what it gave was refused as well.
    throw error instanceof UnauthorizedError ? new SignInNeeded(name) : error;
  }
}

/** What the client says when it knows that the connection has ended. */
const NOTHING_SENT = "closed client";
const CONNECTION_LOST = "Connection closed";

/**
 * A server whose connection is made when a tool is first used, if its tools are
 * known, and again when it was lost, such as after a crash.
 */
class ServerConnection {
  readonly tools: Tool[];
  private client: Promise<MCPClient> | undefined;
  private lost: boolean;
  private closed = false;

  private constructor(
    private readonly name: string,
    private readonly settings: McpServer,
    private readonly folder: string,
    private readonly timeoutMs: number,
    private readonly lists: ToolLists | undefined,
    private readonly signIns: SignIns | undefined,
    tools: McpToolInfo[],
    client?: MCPClient,
  ) {
    this.client = client && Promise.resolve(client);
    this.lost = !client;
    this.tools = tools.map((info) =>
      fromMcpTool(name, this.callTool, info, settings.allow, {
        minutes: settings.reuse,
        // Another address or account can give other results.
        conditions: JSON.stringify(settings),
      }),
    );
  }

  static async open(
    name: string,
    settings: McpServer,
    folder: string,
    timeoutMs: number,
    lists?: ToolLists,
    signIns?: SignIns,
  ): Promise<ServerConnection> {
    // Mistakes in the settings are found at once, also if it is not needed yet.
    resolveServer(settings);
    const make = (tools: McpToolInfo[], client?: MCPClient) =>
      new ServerConnection(
        name,
        settings,
        folder,
        timeoutMs,
        lists,
        signIns,
        tools,
        client,
      );
    const known = lists?.get(name, settings);
    if (known) return make(known);
    const { client, tools } = await connect(
      name,
      settings,
      folder,
      timeoutMs,
      signIns,
    );
    lists?.set(name, settings, tools);
    return make(tools, client);
  }

  describe(): string {
    const count = `${this.tools.length} tool${this.tools.length === 1 ? "" : "s"}`;
    const state = !this.lost
      ? "connected"
      : this.client
        ? "connection lost, connects again when a tool is used"
        : "connects when a tool is first used";
    return `${this.name} - ${count}, ${state}`;
  }

  async close(): Promise<void> {
    this.closed = true;
    await (await this.client)?.close();
  }

  private readonly callTool: CallMcpTool = async (request) => {
    const client = await this.connected(request.options?.signal);
    try {
      return await client.callTool(request);
    } catch (error) {
      const message = errorMessage(error);
      const nothingSent = message.includes(NOTHING_SENT);
      if (!nothingSent && !message.includes(CONNECTION_LOST)) throw error;
      // Another call may have noticed first, and have connected again already.
      if ((await this.client?.catch(() => client)) === client) this.lost = true;
      if (nothingSent)
        return (await this.connected(request.options?.signal)).callTool(
          request,
        );
      throw new Error(
        `The connection to the MCP server '${this.name}' was lost during this call, which may have taken effect. Check before you repeat it.`,
      );
    }
  };

  /** Calls that run side by side wait for the same new connection. */
  private connected(signal?: AbortSignal): Promise<MCPClient> {
    if (this.lost && !this.closed) {
      this.lost = false;
      logEvent("info", "mcp.connecting", this.name);
      this.client = this.reconnect();
      // Every call that waits for it reports the failure.
      this.client.catch(() => undefined);
    }
    return waitAtMost(
      this.timeoutMs,
      `Connecting to the MCP server '${this.name}'`,
      () => this.client!,
      signal,
    );
  }

  private async reconnect(): Promise<MCPClient> {
    try {
      const { name, settings, folder, timeoutMs, signIns } = this;
      const { client, tools } = await connect(
        name,
        settings,
        folder,
        timeoutMs,
        signIns,
      );
      this.lists?.set(name, settings, tools);
      if (this.closed) await client.close();
      return client;
    } catch (error) {
      // The next call tries again.
      this.lost = true;
      throw new Error(
        `MCP server '${this.name}' is not available: ${errorMessage(error)}`,
      );
    }
  }
}

/**
 * Connects to all servers at the same time; one that fails does not stop the
 * rest. Servers that are programs start in `folder`.
 */
export async function connectMcpServers(
  servers: Record<string, McpServer>,
  folder: string,
  timeoutMs = CONNECT_TIMEOUT_MS,
  /** Servers whose tools are in here only start when one is used. */
  lists?: ToolLists,
  /** Without it, the user cannot sign in to servers. */
  signIns?: SignIns,
): Promise<McpConnections> {
  const names = Object.keys(servers);
  const results = await Promise.allSettled(
    names.map((name) =>
      ServerConnection.open(
        name,
        servers[name],
        folder,
        timeoutMs,
        lists,
        signIns,
      ),
    ),
  );
  const connections = results.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );
  return {
    tools: connections.flatMap(({ tools }) => tools),
    problems: results.flatMap((result, index) =>
      result.status === "rejected"
        ? [
            `MCP server '${names[index]}' is not available: ${errorMessage(result.reason)}`,
          ]
        : [],
    ),
    needSignIn: results.flatMap((result, index) =>
      result.status === "rejected" && result.reason instanceof SignInNeeded
        ? [names[index]]
        : [],
    ),
    describe: () => connections.map((connection) => connection.describe()),
    close: async () => {
      await Promise.allSettled(
        connections.map((connection) => connection.close()),
      );
    },
  };
}
