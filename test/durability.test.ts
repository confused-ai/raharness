import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { newConversation } from "../src/agent/history";
import { runAgentTurn } from "../src/agent/turn";
import { waitAtMost } from "../src/concurrency";
import { loadConfig } from "../src/config";
import { SessionStore } from "../src/storage/session-store";
import { INTERRUPTED, wasInterrupted } from "../src/storage/transcript";
import type { Conversation } from "../src/types";
import {
  enterWorkspace,
  start,
  startCli,
  startModel,
  stop,
  textBlock,
  toolBlock,
} from "./support";

setDefaultTimeout(20_000);

const done = (text: string) => [
  start({ input_tokens: 1 }) + textBlock(text) + stop("end_turn"),
];
const slowCommand = [
  start({ input_tokens: 1 }) +
    toolBlock("run_command", { command: "echo x > made.txt; sleep 5" }) +
    stop("tool_use"),
];

const user = (content: string) => ({ role: "user" as const, content });
const calls = (...ids: string[]) => ({
  role: "assistant" as const,
  content: ids.map((id) => ({
    type: "tool_use" as const,
    id,
    name: "calculate",
    input: {},
  })),
});
const result = (id: string, content: string) => ({
  type: "tool_result" as const,
  tool_use_id: id,
  content,
});

async function waitForFile(path: string) {
  for (let waited = 0; !existsSync(path); waited += 20) {
    if (waited > 10_000) throw new Error(`${path} was never made`);
    await Bun.sleep(20);
  }
}

test("a step that was cut off is there after a crash", async () => {
  await enterWorkspace();
  const before: Conversation = {
    ...newConversation(),
    messages: [user("go")],
  };
  const step = { ...before, messages: [...before.messages, calls("1", "2")] };
  const store = new SessionStore("h");
  store.save("a", "/w", before);
  store.stepStarted("a", "/w", step);
  store.toolFinished("a", result("2", "four"));
  // No save and no close: the process is gone.

  const reopened = new SessionStore("h");
  const loaded = reopened.load("a");
  expect(wasInterrupted(loaded)).toBe(true);
  expect(loaded.messages).toEqual([
    ...step.messages,
    {
      role: "user",
      content: [
        { ...result("1", INTERRUPTED), is_error: true },
        result("2", "four"),
      ],
    },
  ]);
  // It goes on from there, and stays complete.
  const longer = { ...loaded, messages: [...loaded.messages, user("again")] };
  reopened.save("a", "/w", longer);
  reopened.close();
  const last = new SessionStore("h");
  expect(last.load("a").messages).toEqual(longer.messages);
  last.close();
  store.close();
});

test("a killed harness knows what it was doing when it continues", async () => {
  const workspace = await enterWorkspace();
  using model = startModel((request) =>
    JSON.stringify(request.messages).includes("Interrupted: the harness")
      ? done("I will check first.")
      : slowCommand,
  );
  const first = startCli(model.url, workspace, ["make it"]);
  await waitForFile(join(workspace, "made.txt"));
  first.cli.kill("SIGKILL");
  await first.cli.exited;

  const second = startCli(
    model.url,
    workspace,
    ["go on", "/exit"],
    ["--continue"],
  );
  expect(await second.output).toContain("I will check first.");
  expect(await second.cli.exited).toBe(0);
  expect(JSON.stringify(model.requests.at(-1)!.messages)).toContain("sleep 5");
});

async function installPlugin(workspace: string, main: string) {
  const root = join(workspace, ".raharness");
  const files = {
    "plugins/mine/plugin.json": JSON.stringify({
      apiVersion: 1,
      version: "1",
      description: "d",
      main: "main.ts",
    }),
    "plugins/mine/main.ts": `export default ${main}`,
    "raharness-plugins.json": JSON.stringify({
      plugins: { mine: { required: true } },
    }),
  };
  for (const [file, text] of Object.entries(files))
    await Bun.write(join(root, file), text);
}

test("a stray error of a plugin ends the harness only if it must", async () => {
  const workspace = await enterWorkspace();
  using model = startModel(() => done("still here"));
  await installPlugin(
    workspace,
    `({ on }) => on("turnStart", () => void Promise.reject(new Error("lost")))`,
  );
  const rejected = startCli(model.url, workspace, ["hi", "again", "/exit"]);
  const output = await rejected.output;
  expect(await rejected.problems).toContain("failed in the background: lost");
  expect(output.split("still here")).toHaveLength(3);
  expect(await rejected.cli.exited).toBe(0);

  await installPlugin(
    workspace,
    `({ onClose }) => {
      setTimeout(() => { throw new Error("very wrong"); }, 500);
      onClose(() => Bun.write(${JSON.stringify(join(workspace, "closed.txt"))}, "x"));
    }`,
  );
  const thrown = startCli(model.url, workspace, []);
  expect(await thrown.problems).toContain("has to stop: very wrong");
  expect(await thrown.cli.exited).toBe(1);
  expect(existsSync(join(workspace, "closed.txt"))).toBe(true);
});

test.each([
  ["SIGTERM", 143],
  ["SIGHUP", 129],
] as const)("%s ends a working harness in order", async (signal, exitCode) => {
  const workspace = await enterWorkspace();
  // The timer must not keep the harness open either.
  await installPlugin(
    workspace,
    `({ onClose }) => {
      setInterval(() => {}, 1_000);
      onClose(() => Bun.write(${JSON.stringify(join(workspace, "closed.txt"))}, "x"));
    }`,
  );
  using model = startModel(() => slowCommand);
  const { cli } = startCli(model.url, workspace, ["make it"]);
  await waitForFile(join(workspace, "made.txt"));
  const startedAt = performance.now();
  cli.kill(signal);
  expect(await cli.exited).toBe(exitCode);
  expect(performance.now() - startedAt).toBeLessThan(4_500);
  expect(existsSync(join(workspace, "closed.txt"))).toBe(true);
});

/** A provider that is down. */
function startBroken(status: number) {
  let requests = 0;
  const server = Bun.serve({
    port: 0,
    fetch: () => {
      requests++;
      return new Response("no", { status });
    },
  });
  return {
    url: `http://localhost:${server.port}`,
    count: () => requests,
    [Symbol.dispose]: () => void server.stop(true),
  };
}

test("another model takes over for the rest of a turn", async () => {
  await enterWorkspace();
  using broken = startBroken(503);
  using model = startModel([
    [
      start({ input_tokens: 1 }) +
        toolBlock("calculate", { expression: "1+1" }) +
        stop("tool_use"),
    ],
    done("two"),
  ]);
  const notices: string[] = [];
  const turn = await runAgentTurn(
    model.config({
      baseUrl: broken.url,
      maxRetries: 0,
      fallbacks: [model.config({ model: "the-other" })],
    }),
    newConversation(),
    "1+1?",
    { onNotice: (notice) => notices.push(notice) },
  );
  expect(turn.text).toBe("two");
  expect(notices.join()).toContain("the-other");
  expect(model.requests).toHaveLength(2);
  // It was not tried again for the second step.
  expect(broken.count()).toBe(1);
});

test("no other model is tried when the request itself is wrong", async () => {
  await enterWorkspace();
  using broken = startBroken(400);
  using model = startModel([done("never")]);
  await expect(
    runAgentTurn(
      model.config({
        baseUrl: broken.url,
        maxRetries: 0,
        fallbacks: [model.config()],
      }),
      newConversation(),
      "hi",
    ),
  ).rejects.toThrow();
  expect(model.requests).toHaveLength(0);
});

test("reads the fallback models, and checks them at the start", () => {
  const env = {
    AI_MODEL: "openai:one",
    OPENAI_API_KEY: "k",
    AI_FALLBACK_MODELS: "openai:one, openai:two",
  };
  expect(loadConfig(env).fallbacks.map(({ model }) => model)).toEqual(["two"]);
  expect(() =>
    loadConfig({ ...env, AI_FALLBACK_MODELS: "mistral:three" }),
  ).toThrow("MISTRAL_API_KEY");
});

test("waiting ends, and leaves the timeout of the caller alone", async () => {
  const never = () => new Promise<never>(() => undefined);
  await expect(waitAtMost(20, "It", never)).rejects.toThrow("20 ms");
  await expect(
    waitAtMost(5_000, "It", never, AbortSignal.timeout(20)),
  ).rejects.toThrow("cancelled");
  const signal = AbortSignal.timeout(100);
  await waitAtMost(5_000, "It", () => "done", signal);
  const { promise, resolve } = Promise.withResolvers<void>();
  signal.addEventListener("abort", () => resolve());
  await promise;
});
