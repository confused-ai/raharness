import { chmod, readFile, stat, symlink, lstat } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { parse } from "dotenv";
import { describeKeys, removeKey } from "../src/cli/keys-command";
import { TARGETS } from "../src/cli/key-targets";
import { Stopped, type Questions } from "../src/cli/questions";
import { setUp } from "../src/cli/setup";
import { changedSettings, saveSettings } from "../src/env-file";
import { KeyRefused, listModels } from "../src/model/model-list";
import type { Environment } from "../src/settings";
import {
  answer,
  cliEnv,
  enterWorkspace,
  mainFile,
  startModel,
} from "./support";

const KEY = "sk-test-0123456789abcdef";

/** Answers by the start of the question; every answer is used once. */
function scripted(answers: [question: string, answer: string][]) {
  const said: string[] = [];
  const hidden: string[] = [];
  const left = [...answers];
  const questions: Questions = {
    signal: new AbortController().signal,
    say: (text) => void said.push(text),
    ask: async (question, options) => {
      const next = left.shift();
      if (!next) throw new Stopped();
      expect(question).toStartWith(next[0]);
      if (options?.hidden) hidden.push(question);
      return next[1];
    },
  };
  return { questions, hidden, left, output: () => said.join("\n") };
}

/** A provider with a list of models at /v1/models, for one key. */
function startList(body: unknown, key = KEY) {
  const seen: Record<string, string>[] = [];
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const headers = Object.fromEntries(request.headers);
      seen.push(headers);
      const isKnown =
        headers.authorization === `Bearer ${key}` ||
        headers["x-api-key"] === key;
      return isKnown
        ? Response.json(body)
        : new Response("wrong key", { status: 401 });
    },
  });
  return {
    url: `http://localhost:${server.port}/v1`,
    seen,
    [Symbol.dispose]: () => void server.stop(true),
  };
}

test("changes only the lines of the settings that are new", () => {
  const text = "# Mine\nA=1\nexport B='two words'\n\n# B=old\nA=2\n";
  const result = changedSettings(text, { A: "3", B: undefined, C: "x #y" });
  expect(result).toBe("# Mine\nA=3\n\n# B=old\nC='x #y'\n");
  expect(parse(result)).toEqual({ A: "3", C: "x #y" });
});

test("keeps the line ends of Windows, and adds one that is missing", () => {
  expect(changedSettings("A=1\r\nB=2", { A: "3" })).toBe("A=3\r\nB=2\r\n");
  expect(changedSettings("", { A: "3" })).toBe("A=3\n");
});

test("leaves settings alone that it does not understand", () => {
  expect(() => changedSettings('A="1\nB=2"\n', { A: "3" })).toThrow(
    "change A by hand",
  );
});

test("saves keys so that only the user can read them", async () => {
  const folder = await enterWorkspace();
  const file = join(folder, "new", ".env");
  await saveSettings(file, { A: "1" });
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  await chmod(file, 0o644);
  await saveSettings(file, { A: "2" });
  expect((await stat(file)).mode & 0o777).toBe(0o600);

  const link = join(folder, "link");
  await symlink(file, link);
  await saveSettings(link, { A: "3" });
  expect((await lstat(link)).isSymbolicLink()).toBe(true);
  expect(await readFile(file, "utf8")).toBe("A=3\n");
});

test("lists the newest models first, without those that cannot chat", async () => {
  using list = startList({
    data: [
      { id: "old", created: 1 },
      { id: "text-embedding", created: 3 },
      { id: "new", created: 2 },
    ],
  });
  const connection = { apiKey: KEY, baseUrl: list.url };
  expect(await listModels("openai", connection)).toEqual(["new", "old"]);
  expect(await listModels("anthropic", connection)).toEqual(["new", "old"]);
  expect(await listModels("azure", connection)).toBeUndefined();
  expect(
    listModels("openai", { ...connection, apiKey: "wrong" }),
  ).rejects.toBeInstanceOf(KeyRefused);
  expect(list.seen).toHaveLength(3);
});

test("adds a key, tries the model with it, and uses it from then on", async () => {
  const folder = await enterWorkspace();
  using model = startModel([answer("OK")]);
  const file = join(folder, ".env");
  const env: Environment = { ANTHROPIC_BASE_URL: model.url };
  const { questions, hidden, left, output } = scripted([
    ["Number or name", "nobody"],
    ["Number or name", "2"],
    ["Key", "has a space"],
    ["Key", KEY],
    ["Name of the model", "claude-test"],
  ]);
  await setUp({ env, file, questions });
  expect(left).toEqual([]);
  expect(hidden).toHaveLength(2);
  expect(output()).toContain("It works.");
  expect(output()).not.toContain(KEY);
  expect(model.headers[0]["x-api-key"]).toBe(KEY);
  const saved = {
    ANTHROPIC_API_KEY: KEY,
    AI_MODEL: "anthropic:claude-test",
  };
  expect(parse(await readFile(file, "utf8"))).toEqual(saved);
  expect(env).toMatchObject(saved);
});

test("asks again for a wrong key, and finds a model by a part of its name", async () => {
  const folder = await enterWorkspace();
  const names = Array.from({ length: 20 }, (_, index) => `model-${index}`);
  using list = startList({ data: names.map((id) => ({ id })) });
  const file = join(folder, ".env");
  const env: Environment = {
    AI_MODEL: "ollama:mine",
    OPENAI_BASE_URL: list.url,
  };
  const { questions, output } = scripted([
    ["Key", "wrong-key"],
    ["Key", KEY],
    ["Number, name", "MODEL-19"],
    ["Number, name", "1"],
    // The server only knows lists, so the request fails.
    ["Number", "3"],
    ["Use openai:model-19 from now on, instead of ollama:mine?", "n"],
  ]);
  await setUp({ env, file, questions, provider: "OpenAI" });
  expect(output()).toContain("does not accept this key");
  expect(output()).toContain("and 5 more");
  expect(output()).toContain("That did not work");
  expect(parse(await readFile(file, "utf8"))).toEqual({
    OPENAI_API_KEY: KEY,
    AI_MODELS: "openai:model-19",
  });
});

test("keeps offering the model that was used before", async () => {
  const folder = await enterWorkspace();
  using model = startModel([answer("OK")]);
  const file = join(folder, ".env");
  const env: Environment = {
    AI_MODEL: "ollama:mine",
    AI_MODELS: "ollama:other",
    ANTHROPIC_API_KEY: KEY,
    ANTHROPIC_BASE_URL: model.url,
  };
  const { questions } = scripted([
    ["Key (not shown, or Enter to keep ••••cdef)", ""],
    ["Name of the model", "claude-test"],
    ["Use anthropic:claude-test from now on", ""],
  ]);
  await setUp({ env, file, questions, provider: "anthropic" });
  expect(parse(await readFile(file, "utf8"))).toEqual({
    AI_MODEL: "anthropic:claude-test",
    AI_MODELS: "ollama:other,ollama:mine",
  });
});

/** The list of OpenRouter at /api/v1, and the ranking of freellmrouter.com at /ranking. */
function startFree(ranked: string[]) {
  const seen: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const { pathname, search } = new URL(request.url);
      const key = request.headers.get("authorization");
      seen.push(`${key} ${pathname}${search}`);
      if (pathname === "/api/v1/models")
        return Response.json({
          data: [
            "paid/best",
            "a/slow:free",
            "b/good:free",
            "openrouter/free",
          ].map((id) => ({ id })),
        });
      if (pathname !== "/ranking/models/ids")
        return new Response("no", { status: 404 });
      return key === "Bearer ranking-key"
        ? Response.json({ ids: ranked, count: ranked.length, requestId: "1" })
        : Response.json({ error: "Invalid key" }, { status: 401 });
    },
  });
  const url = `http://localhost:${server.port}`;
  return {
    env: {
      OPENROUTER_BASE_URL: `${url}/api/v1`,
      FREE_LLM_ROUTER_BASE_URL: `${url}/ranking`,
    },
    seen,
    [Symbol.dispose]: () => void server.stop(true),
  };
}

test("offers only models that are free, those that work best first", async () => {
  const folder = await enterWorkspace();
  using free = startFree(["paid/best", "b/good:free", "gone:free"]);
  const file = join(folder, ".env");
  const env: Environment = { ...free.env };
  const { questions, hidden, left, output } = scripted([
    ["Number or name", "1"],
    ["Key", KEY],
    ["Key", "ranking-key"],
    ["Number, name", "1"],
    // The server only knows lists, so the request fails.
    ["Number", "3"],
  ]);
  await setUp({ env, file, questions });
  expect(left).toEqual([]);
  expect(hidden).toHaveLength(2);
  expect(output()).toContain("50 a day");
  expect(output()).toContain("train on it");
  expect(output()).toContain(
    "   1  b/good:free\n   2  openrouter/free\n   3  a/slow:free\n",
  );
  expect(output()).not.toContain("paid/best");
  // Neither service gets the key of the other.
  expect(free.seen.slice(0, 2)).toEqual([
    `Bearer ${KEY} /api/v1/models`,
    "Bearer ranking-key /ranking/models/ids?useCase=tools&sort=leastIssues&timeRange=24h",
  ]);
  expect(parse(await readFile(file, "utf8"))).toEqual({
    OPENROUTER_API_KEY: KEY,
    FREE_LLM_ROUTER_API_KEY: "ranking-key",
    AI_MODEL: "openrouter:b/good:free",
  });

  const keys = describeKeys(env, {}, file);
  expect(keys).toContain("free-llm-router");
  expect(keys.match(/^openrouter /gm)).toHaveLength(1);
  expect(keys).not.toMatch(/^free /m);
  expect(await removeKey("free-llm-router", env, file)).toContain("Deleted");
});

test.each([
  ["", "Free models"],
  ["wrong-key", "does not accept this key"],
])("offers free models without a ranking, key '%s'", async (key, said) => {
  const folder = await enterWorkspace();
  using free = startFree([]);
  const file = join(folder, ".env");
  const { questions, output } = scripted([
    ["Key", KEY],
    ["Key", key],
    ["Number, name", "1"],
    ["Number", "3"],
  ]);
  await setUp({ env: { ...free.env }, file, questions, provider: "free" });
  expect(output()).toContain(said);
  expect(free.seen.some((line) => line.includes("/ranking"))).toBe(key !== "");
  expect(parse(await readFile(file, "utf8"))).toEqual({
    OPENROUTER_API_KEY: KEY,
    AI_MODEL: "openrouter:openrouter/free",
  });
});

test("saves nothing when the user stops", async () => {
  const folder = await enterWorkspace();
  const file = join(folder, ".env");
  const { questions } = scripted([["Key", KEY]]);
  const env: Environment = { MISTRAL_BASE_URL: "http://localhost:1/v1" };
  expect(setUp({ env, file, questions, provider: "mistral" })).rejects.toThrow(
    "Nothing was changed",
  );
  expect(await Bun.file(file).exists()).toBe(false);
  expect(env.MISTRAL_API_KEY).toBeUndefined();
});

test("asks before a key for Anthropic replaces the gateway", async () => {
  const folder = await enterWorkspace();
  using model = startModel([answer("OK")]);
  const file = join(folder, ".env");
  const text = "BASE_URL=http://localhost:1\nAUTH_TOKEN=token\n";
  await Bun.write(file, text);
  const env: Environment = {
    ...parse(text),
    ANTHROPIC_BASE_URL: model.url,
  };
  const run = (answers: [string, string][]) =>
    setUp({
      env,
      file,
      questions: scripted(answers).questions,
      provider: "anthropic",
    });
  expect(run([["Take it out?", ""]])).rejects.toThrow("Nothing was changed");
  expect(await readFile(file, "utf8")).toBe(text);

  await run([
    ["Take it out?", "y"],
    ["Key", KEY],
    ["Name of the model", "claude-test"],
  ]);
  expect(parse(await readFile(file, "utf8"))).toEqual({
    AUTH_TOKEN: "token",
    ANTHROPIC_API_KEY: KEY,
    AI_MODEL: "anthropic:claude-test",
  });
  expect(env.BASE_URL).toBeUndefined();
});

test("does not send a key to an address without encryption", async () => {
  const folder = await enterWorkspace();
  const { questions, output } = scripted([
    ["Address", "http://example.com/v1"],
  ]);
  const env = {};
  expect(
    setUp({
      env,
      file: join(folder, ".env"),
      questions,
      provider: "openai-compatible",
    }),
  ).rejects.toBeInstanceOf(Stopped);
  await Bun.sleep(0);
  expect(output()).toContain("must use HTTPS outside localhost");
});

test("lists keys without showing them, and deletes one", async () => {
  const folder = await enterWorkspace();
  const file = join(folder, ".env");
  const saved = { OPENAI_API_KEY: KEY, AI_MODEL: "openai:any" };
  await saveSettings(file, saved);
  const env = { ...saved, GROQ_API_KEY: "short" };
  const list = describeKeys(env, saved, file);
  expect(list).toContain("••••cdef");
  expect(list).toMatch(/openai .*\(in use\)/);
  expect(list).toMatch(/groq +•••• +your shell/);
  expect(list).not.toContain(KEY);
  expect(list).not.toContain("short");

  expect(await removeKey("groq", env, file)).toContain("Unset it there");
  expect(await removeKey("openai", env, file)).toContain("Your model needs it");
  expect(await readFile(file, "utf8")).toBe("AI_MODEL=openai:any\n");
  expect(removeKey("nobody", env, file)).rejects.toThrow("Unknown provider");
});

test("every provider can be chosen, with its key and its settings", () => {
  for (const { id, keyName, keyOptional } of TARGETS)
    expect(keyName !== undefined || keyOptional, id).toBe(true);
});

/** The program in a terminal of its own. */
function startProgram(folder: string, args: string[], env: Environment = {}) {
  let output = "";
  let everything = "";
  const { AUTH_TOKEN, BASE_URL, ...rest } = cliEnv("", folder);
  const decoder = new TextDecoder();
  const cli = Bun.spawn([process.execPath, mainFile, ...args], {
    cwd: folder,
    env: { ...rest, MASCOT: "off", ...env },
    terminal: {
      cols: 120,
      rows: 50,
      data: (_terminal, data) => {
        const text = decoder.decode(data, { stream: true });
        output += text;
        everything += text;
      },
    },
  });
  return {
    exited: cli.exited,
    all: () => everything,
    async answer(question: string, text: string) {
      const end = Date.now() + 15_000;
      while (!output.includes(question)) {
        if (Date.now() > end)
          throw new Error(
            `No "${question}" in ${JSON.stringify(output.slice(-1500))}`,
          );
        await Bun.sleep(10);
      }
      output = output.slice(output.indexOf(question) + question.length);
      cli.terminal!.write(text);
    },
    [Symbol.dispose]: () => cli.kill("SIGKILL"),
  };
}

test("asks a new user for a key, hides it, and then starts", async () => {
  const folder = await enterWorkspace();
  using model = startModel([answer("OK"), answer("Hello from the model.")]);
  using cli = startProgram(folder, [], { ANTHROPIC_BASE_URL: model.url });
  await cli.answer("Welcome!", "");
  await cli.answer("Number or name: ", "anthropic\r");
  await cli.answer("Key (not shown): ", `${KEY}\r`);
  await cli.answer("Name of the model: ", "claude-test\r");
  await cli.answer("It works.", "");
  await cli.answer("Saved in .env", "");
  await cli.answer("sk anything", "hello\r");
  await cli.answer("Hello from the model.", "");
  await cli.answer("sk anything", "/keys\r");
  await cli.answer("••••cdef", "");
  await cli.answer("sk anything", "/exit\r");
  expect(await cli.exited).toBe(0);
  expect(model.requests).toHaveLength(2);
  expect(cli.all()).not.toContain(KEY);
  expect(await readFile(join(folder, ".env"), "utf8")).toContain(KEY);
}, 60_000);

test("Ctrl-C during the setup changes nothing", async () => {
  const folder = await enterWorkspace();
  using cli = startProgram(folder, ["setup", "openai"]);
  await cli.answer("Key (not shown): ", `${KEY}\u0003`);
  await cli.answer("Nothing was changed.", "");
  expect(await cli.exited).toBe(1);
  expect(cli.all()).not.toContain(KEY);
  expect(await Bun.file(join(folder, ".env")).exists()).toBe(false);
}, 30_000);

test("without a terminal, says how to add a key", async () => {
  const folder = await enterWorkspace();
  const { AUTH_TOKEN, BASE_URL, ...env } = cliEnv("", folder);
  const run = async (...args: string[]) => {
    const cli = Bun.spawn([process.execPath, mainFile, ...args], {
      cwd: folder,
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, problems, code] = await Promise.all([
      new Response(cli.stdout).text(),
      new Response(cli.stderr).text(),
      cli.exited,
    ]);
    return { out, problems, code };
  };
  const [start, setup, keys] = await Promise.all([
    run(),
    run("setup"),
    run("keys"),
  ]);
  expect(start.problems).toContain(
    "AUTH_TOKEN is required. Run `bun start setup`",
  );
  expect(start.code).toBe(1);
  expect(setup.problems).toContain("needs a terminal");
  expect(keys.out).toContain("No keys are set.");
}, 30_000);

test("offers the models that a gateway lists", async () => {
  const folder = await enterWorkspace();
  using list = startList({ data: [{ id: "one" }, { id: "two" }] });
  const file = join(folder, ".env");
  const { questions, left, output } = scripted([
    ["Address", list.url],
    ["Key", KEY],
    ["Number, name, or a word", "2"],
    // This server has a list, but no model that answers.
    ["Number: ", "3"],
  ]);
  await setUp({ env: {}, file, questions, provider: "gateway" });
  expect(left).toEqual([]);
  expect(output()).toContain("1  one");
  expect(parse(await readFile(file, "utf8"))).toEqual({
    BASE_URL: list.url,
    AUTH_TOKEN: KEY,
    AI_MODEL: "two",
  });
});
