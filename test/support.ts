import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spending } from "../src/agent/spending";
import { Memory } from "../src/storage/memory";
import { TurnFiles } from "../src/agent/turn-files";
import { BUILT_IN_AGENTS } from "../src/agents/built-in";
import { delegateTool } from "../src/agents/delegate";
import { AgentChoice } from "../src/cli/agent-choice";
import { OutsideText } from "../src/permissions/outside";
import { Permissions } from "../src/cli/permissions";
import { Session } from "../src/cli/session";
import type { Approval, ApprovalRequest, View } from "../src/cli/view";
import type { Work } from "../src/cli/work";
import { loadConfig } from "../src/config";
import type { Knowledge } from "../src/knowledge/knowledge";
import { configureLogger } from "../src/logger";
import { PluginHost } from "../src/plugins/host";
import { SkillSet } from "../src/skills/skill-set";
import { Toolbox, builtInTools } from "../src/tools";
import { KnownFiles } from "../src/tools/known-files";
import type { HarnessConfig } from "../src/types";

const toolbox = new Toolbox(builtInTools);
export const approvalReason = toolbox.approvalReason.bind(toolbox);
export const executeTool = (
  name: string,
  input: unknown,
  timeoutMs: number,
  signal?: AbortSignal,
) => toolbox.execute(name, input, { timeoutMs, signal });

/** As if the model had read these files. */
export async function filesRead(...paths: string[]): Promise<KnownFiles> {
  const files = new KnownFiles();
  for (const path of paths)
    files.saw(await realpath(path), await Bun.file(path).bytes());
  return files;
}

type Event = Record<string, unknown> & { type: string };

export const sse = (event: Event): string =>
  `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

export const blockEnd = (index: number): string =>
  sse({ type: "content_block_stop", index });

export const textBlock = (text: string, index = 0): string =>
  sse({
    type: "content_block_start",
    index,
    content_block: { type: "text", text: "" },
  }) +
  sse({
    type: "content_block_delta",
    index,
    delta: { type: "text_delta", text },
  }) +
  blockEnd(index);

export const toolBlock = (
  name: string,
  input: unknown,
  index = 0,
  json = JSON.stringify(input),
): string =>
  sse({
    type: "content_block_start",
    index,
    content_block: {
      type: "tool_use",
      id: `tool_${crypto.randomUUID()}`,
      name,
      input: {},
    },
  }) +
  sse({
    type: "content_block_delta",
    index,
    delta: { type: "input_json_delta", partial_json: json },
  }) +
  blockEnd(index);

export const start = (usage: Record<string, number>): string =>
  sse({ type: "message_start", message: { usage } });

export const stop = (reason: string, outputTokens = 0): string =>
  sse({
    type: "message_delta",
    delta: { stop_reason: reason },
    usage: { output_tokens: outputTokens },
  }) + sse({ type: "message_stop" });

type ModelRequest = {
  system: any;
  tools?: { name: string }[];
  messages: { role: string; content: any }[];
};
type Reply = (string | Uint8Array<ArrayBuffer>)[];

/**
 * Each reply is the list of chunks to stream for one request. Agents that run
 * side by side need a function, because their requests come in any order.
 */
export function startModel(
  replies: Reply[] | ((request: ModelRequest) => Reply | undefined),
  /** The error in place of a reply that is missing. */
  refusal = "no reply scripted",
) {
  const requests: ModelRequest[] = [];
  const headers: Record<string, string>[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      // The harness looks up the model at providers that tell its window.
      const { pathname } = new URL(request.url);
      if (request.method === "GET" || pathname === "/api/generate")
        return new Response("not found", { status: 404 });
      headers.push(Object.fromEntries(request.headers));
      const body = (await request.json()) as ModelRequest;
      requests.push(body);
      const chunks = Array.isArray(replies) ? replies.shift() : replies(body);
      if (!chunks) return new Response(refusal, { status: 400 });
      return new Response(
        new ReadableStream({
          async start(controller) {
            for (const chunk of chunks) {
              controller.enqueue(
                typeof chunk === "string"
                  ? new TextEncoder().encode(chunk)
                  : chunk,
              );
              await Bun.sleep(15);
            }
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  const url = `http://localhost:${server.port}`;
  return {
    url,
    requests,
    headers,
    config: (overrides: Partial<HarnessConfig> = {}): HarnessConfig => ({
      ...testConfig(url),
      ...overrides,
    }),
    [Symbol.dispose]: () => void server.stop(true),
  };
}

export function testConfig(baseUrl: string): HarnessConfig {
  return loadConfig({ AUTH_TOKEN: "test-token", BASE_URL: baseUrl });
}

/** Moves the test into an empty workspace; tools always act on the current directory. */
export async function enterWorkspace(): Promise<string> {
  const path = await realpath(await mkdtemp(join(tmpdir(), "harness-test-")));
  process.chdir(path);
  configureLogger(join(path, "test.log"));
  return path;
}

/** A user interface that shows nothing and declines every tool. */
export const silentView = (): View => ({
  open: () => undefined,
  message: async () => undefined,
  commandsChanged: () => undefined,
  sentMeanwhile: () => undefined,
  approve: async () => ({ approved: false, feedback: "" }),
  allowed: async () => undefined,
  choose: async () => undefined,
  note: () => undefined,
  problem: () => undefined,
  conversationOpened: () => undefined,
  workStarted: () => undefined,
  workStopping: () => undefined,
  workEnded: () => undefined,
  replyStarted: () => undefined,
  replyText: () => undefined,
  replyEnded: () => undefined,
  toolStarted: () => undefined,
  toolOutput: () => undefined,
  toolEnded: () => undefined,
  helperStarted: () => undefined,
  helperEnded: () => undefined,
  close: async () => undefined,
});

export const mainFile = join(import.meta.dir, "..", "main.ts");

export const cliEnv = (baseUrl: string, workspace: string) => ({
  PATH: Bun.env.PATH,
  HOME: workspace,
  TERM: "xterm-256color",
  AUTH_TOKEN: "test-token",
  BASE_URL: baseUrl,
  LOG_FILE: join(workspace, "cli.log"),
  // Otherwise the tools would depend on what is installed.
  CHROME_PATH: "off",
});

/**
 * Starts the CLI with these input lines, and approves whatever it asks.
 * `problems` is what it writes to stderr.
 */
export function startCli(
  baseUrl: string,
  workspace: string,
  lines: string[],
  args: string[] = [],
  env: Record<string, string> = {},
) {
  const cli = Bun.spawn([process.execPath, mainFile, ...args], {
    cwd: workspace,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...cliEnv(baseUrl, workspace), ...env },
  });
  const send = (line: string) => {
    cli.stdin.write(`${line}\n`);
    cli.stdin.flush();
  };
  send(lines.join("\n"));
  const output = (async () => {
    let text = "";
    let prompts = 0;
    for await (const chunk of cli.stdout.pipeThrough(new TextDecoderStream())) {
      text += chunk;
      // An answer that comes before the question does not count.
      for (; text.split("[y/N]").length - 1 > prompts; prompts++) send("y");
    }
    return text;
  })();
  return { cli, output, problems: new Response(cli.stderr).text() };
}

/** An image of one dot. */
export const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

export const answer = (text: string, tokens = 0) => [
  start({ input_tokens: tokens }) + textBlock(text) + stop("end_turn"),
];
export const call = (name: string, input: unknown, tokens = 0) => [
  start({ input_tokens: tokens }) + toolBlock(name, input) + stop("tool_use"),
];

/** Agents that talk to a local model; nothing in the home folder is used. */
export function startTestWork(
  url: string,
  {
    limit = 1_000_000,
    signal = new AbortController().signal,
    plugins = new PluginHost(),
    knowledge = undefined as Knowledge | undefined,
    skills = new SkillSet(),
    permissions = new Permissions(),
  } = {},
) {
  const before = { ...Bun.env };
  Object.assign(Bun.env, {
    AI_MODEL: "some-model",
    BASE_URL: url,
    AUTH_TOKEN: "test-token",
  });
  const agents = new Map(BUILT_IN_AGENTS.map((agent) => [agent.name, agent]));
  const approvals: string[] = [];
  const notes: string[] = [];
  const view = Object.assign(silentView(), {
    note: (text: string) => void notes.push(text),
    approve: async ({ call, helper }: ApprovalRequest): Promise<Approval> => {
      approvals.push(`${call.name}, for ${helper?.name ?? "the user"}`);
      return { approved: true, always: false };
    },
  });
  const session = new Session(undefined, () => undefined);
  const work: Work = {
    choice: new AgentChoice(
      agents,
      [...builtInTools, delegateTool(agents)],
      () => undefined,
    ),
    session,
    view,
    permissions,
    outside: new OutsideText(),
    plugins,
    skills,
    spending: new Spending(limit),
    memory: new Memory(),
    files: new TurnFiles(() => Promise.reject(new Error("Not kept here."))),
    undoPoint: session.undoPoint(),
    knowledge,
    signal,
  };
  return {
    work,
    approvals,
    notes,
    [Symbol.dispose]: () => {
      for (const name of ["AI_MODEL", "BASE_URL", "AUTH_TOKEN"])
        if (before[name] === undefined) delete Bun.env[name];
        else Bun.env[name] = before[name];
    },
  };
}

export const toolNames = (request: { tools?: { name: string }[] }) =>
  (request.tools ?? []).map(({ name }) => name);
export const lastMessage = (request: { messages: { content: any }[] }) =>
  JSON.stringify(request.messages.at(-1)!.content);
