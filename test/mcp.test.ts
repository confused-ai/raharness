import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { runAgentTurn } from "../src/agent/turn";
import { newConversation } from "../src/agent/history";
import { connectMcpServers, type McpConnections } from "../src/mcp/connect";
import {
  parseMcpSettings,
  readMcpSettings,
  resolveServer,
} from "../src/mcp/settings";
import { ToolLists } from "../src/mcp/tool-lists";
import { fromMcpTool, resultText, toolName } from "../src/mcp/tools";
import { Toolbox, builtInTools } from "../src/tools";
import { answer } from "./mcp-server";
import {
  enterWorkspace,
  startModel,
  stop,
  textBlock,
  toolBlock,
} from "./support";

let workspace: string;
let folder: string;
let mcp: McpConnections | undefined;

const connect = async (
  servers: object,
  timeoutMs?: number,
  lists?: ToolLists,
) =>
  (mcp = await connectMcpServers(
    parseMcpSettings(JSON.stringify({ mcpServers: servers })),
    folder,
    timeoutMs,
    lists,
  ));

const stdioServer = {
  command: process.execPath,
  args: [join(import.meta.dir, "mcp-server.ts"), "${PWD}"],
  env: { GIVEN: "${MCP_TEST_VALUE}" },
};

beforeEach(async () => {
  workspace = await enterWorkspace();
  Bun.env.MCP_TEST_VALUE = "from the environment";
  folder = join(workspace, "settings");
  await mkdir(folder);
});

afterEach(async () => {
  await mcp?.close();
  mcp = undefined;
  delete Bun.env.MCP_TEST_VALUE;
});

test("offers the tools of a program, and asks unless they are allowed", async () => {
  const { tools, problems } = await connect({
    local: { ...stdioServer, allow: ["ec*"] },
  });
  expect(problems).toEqual([]);
  const toolbox = new Toolbox(tools);
  expect(toolbox.definitions.map(({ name }) => name)).toEqual([
    "local__echo",
    "local__info",
    "local__hang",
    "local__fail",
  ]);
  expect(
    await toolbox.approvalReason("local__echo", { text: "a" }),
  ).toBeUndefined();
  expect(await toolbox.approvalReason("local__info", {})).toContain("'local'");
  expect(toolbox.effect("local__echo", { text: "a" })).toEqual({
    kind: "none",
  });
  expect(toolbox.effect("local__info", {})).toEqual({ kind: "run-command" });

  const context = { timeoutMs: 5_000 };
  expect(await toolbox.execute("local__echo", { text: "a" }, context)).toBe(
    "echo: a",
  );
  await expect(toolbox.execute("local__fail", {}, context)).rejects.toThrow(
    "it broke",
  );
});

test("a program starts outside the workspace and without the harness's keys", async () => {
  const token = Bun.env.AUTH_TOKEN;
  Bun.env.AUTH_TOKEN = "do-not-pass-on";
  try {
    const { tools } = await connect({ local: stdioServer });
    const info = await new Toolbox(tools).execute(
      "local__info",
      {},
      { timeoutMs: 5_000 },
    );
    expect(JSON.parse(info)).toEqual({
      cwd: folder,
      args: [workspace],
      given: "from the environment",
      token: "none",
    });
  } finally {
    if (token === undefined) delete Bun.env.AUTH_TOKEN;
    else Bun.env.AUTH_TOKEN = token;
  }
});

test("a tool that does not answer can be stopped, and others still work", async () => {
  const { tools } = await connect({ local: stdioServer });
  const toolbox = new Toolbox(tools);
  await expect(
    toolbox.execute("local__hang", {}, { timeoutMs: 100 }),
  ).rejects.toThrow();
  await expect(
    toolbox.execute(
      "local__hang",
      {},
      { timeoutMs: 60_000, signal: AbortSignal.timeout(100) },
    ),
  ).rejects.toThrow();
  expect(
    await toolbox.execute(
      "local__echo",
      { text: "still here" },
      { timeoutMs: 5_000 },
    ),
  ).toBe("echo: still here");
});

test("a server that ended is started again", async () => {
  const { tools } = await connect({ local: stdioServer });
  const echo = (text: string) =>
    new Toolbox(tools).execute("local__echo", { text }, { timeoutMs: 5_000 });
  // The call may have done something, so it is not repeated.
  await expect(echo("crash")).rejects.toThrow("may have taken effect");
  expect(await Promise.all([echo("a"), echo("b")])).toEqual([
    "echo: a",
    "echo: b",
  ]);
  // Nothing was sent here, so the agent does not notice.
  expect(await echo("leave")).toBe("echo: leave");
  await Bun.sleep(300);
  expect(await echo("back")).toBe("echo: back");
});

test("a server whose tools are known only starts when one is used", async () => {
  const lists = new ToolLists(join(folder, "tools.json"));
  const first = await connect({ local: stdioServer }, undefined, lists);
  expect(first.describe()).toEqual(["local - 4 tools, connected"]);
  await first.close();

  const { tools, describe } = await connect(
    { local: stdioServer },
    undefined,
    lists,
  );
  expect(tools.map(({ definition }) => definition)).toEqual(
    first.tools.map(({ definition }) => definition),
  );
  expect(describe()[0]).toContain("connects when a tool is first used");
  const toolbox = new Toolbox(tools);
  expect(
    await toolbox.execute("local__echo", { text: "a" }, { timeoutMs: 5_000 }),
  ).toBe("echo: a");
  expect(describe()).toEqual(["local - 4 tools, connected"]);
  await mcp!.close();

  // Closing one that was never needed, and mistakes, which still show at once.
  await (await connect({ local: stdioServer }, undefined, lists)).close();
  delete Bun.env.MCP_TEST_VALUE;
  expect(
    (await connect({ local: stdioServer }, undefined, lists)).problems[0],
  ).toContain("MCP_TEST_VALUE is not set");
});

test("tool lists are only used while they are recent and fit the settings", async () => {
  const file = join(folder, "tools.json");
  const lists = new ToolLists(file);
  const [settings, other] = Object.values(
    parseMcpSettings(
      '{"mcpServers": {"a": {"command": "x"}, "b": {"command": "y"}}}',
    ),
  );
  const tools = [{ name: "t", inputSchema: { type: "object" as const } }];
  lists.set("a", settings, tools);
  expect(lists.get("a", settings)).toEqual(tools);
  expect(lists.get("a", other)).toBeUndefined();
  expect(lists.get("b", settings)).toBeUndefined();

  const saved = await Bun.file(file).text();
  await Bun.write(file, saved.replace(/"at": \d+/, '"at": 1000'));
  expect(lists.get("a", settings)).toBeUndefined();
  await Bun.write(file, saved.replace('"object"', '"text"'));
  expect(lists.get("a", settings)).toBeUndefined();
  await Bun.write(file, saved);
  lists.clear();
  expect(lists.get("a", settings)).toBeUndefined();
});

test("commands cannot read the settings", async () => {
  const file = join(folder, "raharness-mcp.json");
  await Bun.write(file, "original");
  const toolbox = new Toolbox(builtInTools);
  const context = { timeoutMs: 10_000 };
  const output = await toolbox
    .execute("run_command", { command: `cat ${file}` }, context)
    .catch(String);
  expect(output).not.toContain("original");
  expect(
    await toolbox.approvalReason("read_file", { path: file }),
  ).toBeDefined();
});

test("a server that fails or hangs does not stop the others", async () => {
  const { tools, problems } = await connect(
    {
      missing: { command: "no-such-program-here" },
      hangs: { command: "sleep", args: ["30"] },
      unset: { url: "https://example.com", headers: { a: "${NOT_SET_HERE}" } },
      plain: { url: "http://example.com/mcp" },
      local: stdioServer,
    },
    2_000,
  );
  expect(tools).toHaveLength(4);
  expect(problems).toHaveLength(4);
  expect(problems[0]).toContain("'missing'");
  expect(problems[1]).toContain("'hangs'");
  expect(problems[2]).toContain("NOT_SET_HERE is not set");
  expect(problems[3]).toContain("HTTPS");
});

test("a model uses a tool of an HTTP server, once approved", async () => {
  const keys = new Set<string | null>();
  using server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      keys.add(request.headers.get("authorization"));
      const reply = answer(
        (await request.json()) as Parameters<typeof answer>[0],
      );
      return reply ? Response.json(reply) : new Response(null, { status: 202 });
    },
  });
  const { tools } = await connect({
    web: {
      url: `http://localhost:${server.port}/mcp`,
      headers: { Authorization: "Bearer ${MCP_TEST_VALUE}" },
    },
  });
  const call = [toolBlock("web__echo", { text: "hello" }) + stop("tool_use")];
  using model = startModel([
    call,
    call,
    [textBlock("Done.") + stop("end_turn")],
  ]);
  const answers = [false, true];
  const turn = await runAgentTurn(model.config(), newConversation(), "go", {
    tools: new Toolbox([...builtInTools, ...tools]),
    approveTool: async () => answers.shift()!,
  });
  const results = turn.conversation.messages
    .map(({ content }) => content[0])
    .flatMap((block) =>
      typeof block === "object" && block.type === "tool_result"
        ? [block.content]
        : [],
    );
  expect(results).toEqual(["User declined this tool call.", "echo: hello"]);
  expect([...keys]).toEqual(["Bearer from the environment"]);
});

test("tool names are valid for providers and stay unique", () => {
  expect(toolName("a", "read_file")).toBe("a__read_file");
  expect(toolName("a", "x.y")).toMatch(/^a__x_y_[0-9a-f]{8}$/);
  expect(toolName("a", "x.y")).not.toBe(toolName("a", "x/y"));
  expect(toolName("a", "n".repeat(100))).toHaveLength(64);
});

test("results are text without secrets", async () => {
  expect(
    resultText({
      content: [
        { type: "text", text: "a" },
        { type: "image", data: "AAAA", mimeType: "image/png" },
      ],
    }),
  ).toBe("a\n[image not shown]");
  const key = `sk-proj-${"a1B2".repeat(8)}`;
  const tool = fromMcpTool(
    "a",
    async () => ({ content: [{ type: "text", text: key }] }),
    { name: "leak", inputSchema: { type: "object" } },
    [],
  );
  expect(await tool.run({}, { timeoutMs: 1_000 })).not.toContain(key);
});

test("settings are optional, and mistakes in them are explained", async () => {
  const file = join(workspace, "raharness-mcp.json");
  expect(await readMcpSettings(file)).toEqual({});
  await Bun.write(file, "{");
  await expect(readMcpSettings(file)).rejects.toThrow("Could not read");
  await Bun.write(file, '{"mcpServers": {"a": {"comand": "x"}}}');
  await expect(readMcpSettings(file)).rejects.toThrow("mcpServers.a");
  await Bun.write(file, '{"mcpServers": {"a__b": {"command": "x"}}}');
  await expect(readMcpSettings(file)).rejects.toThrow("letters, digits or -");
  const [server] = Object.values(
    parseMcpSettings('{"mcpServers": {"a": {"url": "http://localhost:1/"}}}'),
  );
  expect(resolveServer(server)).toMatchObject({ type: "http", allow: [] });
});
