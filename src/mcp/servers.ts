import { errorMessage } from "../errors";
import type { Tool } from "../tools/tool";
import { connectMcpServers, type McpConnections } from "./connect";
import {
  changeMcpSettings,
  readMcpSettings,
  resolveServer,
  type McpServer,
  type RemoteServer,
} from "./settings";
import { signIn } from "./sign-in";
import { usesSignIn, type SignIns } from "./sign-ins";
import type { ToolLists } from "./tool-lists";

/** Where a program starts, and which servers were set up there. */
export type ServerGroup = {
  servers: Record<string, McpServer>;
  folder: string;
};

type Entry = {
  name: string;
  settings: McpServer;
  folder: string;
  isFromPlugin: boolean;
  connections: McpConnections;
};

type Options = {
  /** The user's own servers. Those of plugins cannot be changed here. */
  file: string;
  folder: string;
  lists: ToolLists;
  signIns: SignIns;
};

/** All MCP servers of a session. The user can add some and sign in while it runs. */
export class McpServers {
  private entries: Entry[] = [];
  private fileProblems: string[] = [];

  constructor(private readonly options: Options) {}

  /** Mistakes in the settings become problems. `connecting` gets how many are asked. */
  async open(
    plugins: ServerGroup[],
    connecting: (count: number) => void,
  ): Promise<void> {
    const { file, folder, lists } = this.options;
    const own = await readMcpSettings(file).catch((error: unknown) => {
      this.fileProblems.push(errorMessage(error));
      return {};
    });
    const wanted = [
      ...entriesOf({ servers: own, folder }, false),
      ...plugins.flatMap((group) => entriesOf(group, true)),
    ];
    const count = wanted.filter(
      ({ name, settings }) => !lists.get(name, settings),
    ).length;
    if (count > 0) connecting(count);
    this.entries = await Promise.all(wanted.map((each) => this.connect(each)));
  }

  /**
   * Connects to the servers of these plugins, instead of those that plugins had
   * before. Every one is asked for its tools: its program may have changed.
   */
  async usePlugins(plugins: ServerGroup[]): Promise<void> {
    const wanted = plugins.flatMap((group) => entriesOf(group, true));
    for (const { name, settings } of wanted)
      this.options.lists.forget(name, settings);
    const connected = await Promise.all(
      wanted.map((each) => this.connect(each)),
    );
    const before = this.entries.filter(({ isFromPlugin }) => isFromPlugin);
    this.entries = [
      ...this.entries.filter(({ isFromPlugin }) => !isFromPlugin),
      ...connected,
    ];
    await Promise.all(before.map(({ connections }) => connections.close()));
  }

  /** What is wrong with the servers of plugins. */
  get pluginProblems(): string[] {
    return this.entries.flatMap(({ isFromPlugin, connections }) =>
      isFromPlugin ? connections.problems : [],
    );
  }

  get tools(): Tool[] {
    return this.entries.flatMap(({ connections }) => connections.tools);
  }

  get problems(): string[] {
    return [
      ...this.fileProblems,
      ...this.entries.flatMap(({ connections }) => connections.problems),
    ];
  }

  describe(): string[] {
    return this.entries.flatMap(({ connections }) => connections.describe());
  }

  get names(): string[] {
    return this.entries.map(({ name }) => name);
  }

  get needSignIn(): string[] {
    return this.entries.flatMap(({ connections }) => connections.needSignIn);
  }

  /** The tools of one server, and why it cannot be used if that is so. */
  stateOf(name: string): { tools: number; problem?: string } {
    const { connections } = this.find(name);
    return {
      tools: connections.tools.length,
      problem: connections.problems[0],
    };
  }

  /** Every server is asked for its tools again at the next start. */
  forgetTools(): void {
    this.options.lists.clear();
  }

  async signIn(
    name: string,
    open: (address: string) => void,
    signal: AbortSignal,
  ): Promise<void> {
    const entry = this.find(name);
    const server = remote(entry);
    if (!usesSignIn(server))
      throw new Error(
        `${name} already uses the key in its Authorization header. Take that out of the settings to sign in instead.`,
      );
    const result = await signIn(server, open, signal);
    this.options.signIns.set(name, server.url, result);
    await this.reopen(entry);
  }

  /** Returns whether there was a sign-in. */
  async signOut(name: string): Promise<boolean> {
    const entry = this.find(name);
    const { url } = remote(entry);
    const { signIns } = this.options;
    if (!signIns.get(name, url)) return false;
    signIns.set(name, url, undefined);
    await this.reopen(entry);
    return true;
  }

  async add(name: string, url: string): Promise<void> {
    if (this.names.includes(name))
      throw new Error(`There is already a server named ${name}.`);
    const { file, folder } = this.options;
    await changeMcpSettings(file, name, { url });
    const settings = (await readMcpSettings(file))[name];
    this.entries.push(
      await this.connect({ name, settings, folder, isFromPlugin: false }),
    );
  }

  async remove(name: string): Promise<void> {
    const entry = this.find(name);
    const { file, lists, signIns } = this.options;
    if (!(await readMcpSettings(file))[name])
      throw new Error(`${name} belongs to a plugin, which has to be removed.`);
    await changeMcpSettings(file, name, undefined);
    this.entries = this.entries.filter((each) => each !== entry);
    lists.forget(name, entry.settings);
    if ("url" in entry.settings)
      signIns.set(name, remote(entry).url, undefined);
    await entry.connections.close();
  }

  async close(): Promise<void> {
    await Promise.all(
      this.entries.map(({ connections }) => connections.close()),
    );
  }

  private find(name: string): Entry {
    const entry = this.entries.find((each) => each.name === name);
    if (entry) return entry;
    throw new Error(
      this.names.length > 0
        ? `There is no server '${name}'. Use one of: ${this.names.join(", ")}.`
        : "There are no MCP servers yet. Add one: /mcp add <name> <address>",
    );
  }

  private async connect(entry: Omit<Entry, "connections">): Promise<Entry> {
    const { name, settings, folder } = entry;
    const { lists, signIns } = this.options;
    const connections = await connectMcpServers(
      { [name]: settings },
      folder,
      undefined,
      lists,
      signIns,
    );
    return { ...entry, connections };
  }

  /** Another account can have other tools. */
  private async reopen(entry: Entry): Promise<void> {
    this.options.lists.forget(entry.name, entry.settings);
    await entry.connections.close();
    const { connections } = await this.connect(entry);
    entry.connections = connections;
  }
}

const entriesOf = (
  { servers, folder }: ServerGroup,
  isFromPlugin: boolean,
): Omit<Entry, "connections">[] =>
  Object.entries(servers).map(([name, settings]) => ({
    name,
    settings,
    folder,
    isFromPlugin,
  }));

function remote({ name, settings }: Omit<Entry, "connections">): RemoteServer {
  const server = resolveServer(settings);
  if ("url" in server) return server;
  throw new Error(
    `${name} is a program on this computer, so there is no sign-in in the browser. Give it a key in "env" in the settings.`,
  );
}
