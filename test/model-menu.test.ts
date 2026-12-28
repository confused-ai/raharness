import { expect, test } from "bun:test";
import type { Key } from "ink";
import type { Choice, Command } from "../src/cli/commands";
import { ListedModels } from "../src/cli/listed-models";
import { Prompt } from "../src/cli/terminal/prompt";
import { withInferenceProfiles } from "../src/model/inference-profile";

/** A service that lists these models for one key. */
function startService(key: string, models: string[]) {
  const keys: (string | null)[] = [];
  const server = Bun.serve({
    port: 0,
    fetch({ headers, url }) {
      const given =
        headers.get("x-api-key") ??
        headers.get("authorization")?.replace("Bearer ", "") ??
        null;
      keys.push(given);
      if (given !== key || !new URL(url).pathname.endsWith("/v1/models"))
        return new Response("no", { status: 401 });
      return Response.json({ data: models.map((id) => ({ id })) });
    },
  });
  return {
    url: `http://localhost:${server.port}`,
    keys,
    [Symbol.dispose]: () => void server.stop(true),
  };
}

const values = (choices: Choice[]) => choices.map(({ value }) => value);

test("lists the models of the gateway and of every provider with a key", async () => {
  using gateway = startService("token", [
    "openai.gpt",
    "anthropic.claude",
    "openai.gpt",
    "cohere.embed",
  ]);
  using other = startService("own-key", ["small", "large"]);
  using broken = startService("another-key", ["never"]);
  const env = {
    BASE_URL: gateway.url,
    AUTH_TOKEN: "token",
    ANTHROPIC_API_KEY: "not used with a gateway",
    OPENAI_COMPATIBLE_API_KEY: "own-key",
    OPENAI_COMPATIBLE_BASE_URL: `${other.url}/v1`,
    GROQ_API_KEY: "wrong",
    GROQ_BASE_URL: `${broken.url}/v1`,
  };
  const listed = new ListedModels();
  await listed.load(env, []);
  expect(values(listed.choices)).toEqual([
    "anthropic.claude",
    "openai.gpt",
    "openai-compatible:small",
    "openai-compatible:large",
  ]);

  // Only the service that did not answer is asked again, each with its own key.
  await listed.load(env, []);
  expect(gateway.keys).toEqual(["token"]);
  expect(other.keys).toEqual(["own-key"]);
  expect(broken.keys).toEqual(["wrong", "wrong"]);
});

test("asks no service without a key, unless a known model uses it", async () => {
  using ollama = startService("", []);
  const listed = new ListedModels();
  await listed.load({}, []);
  expect(listed.choices).toEqual([]);
  await listed.load({ OLLAMA_BASE_URL: `${ollama.url}/v1` }, ["ollama:mine"]);
  expect(ollama.keys).toHaveLength(1);
});

test("the menu of a command shows choices that are loaded later", async () => {
  const listed: Choice[] = [{ value: "first", description: "" }];
  const loading = Promise.withResolvers<void>();
  let loads = 0;
  const command: Command = {
    name: "/model",
    argument: "[name]",
    description: "",
    choices: () => listed,
    load: () => {
      loads++;
      return loading.promise;
    },
  };
  let changes = 0;
  const prompt = new Prompt(
    async () => [],
    () => void changes++,
  );
  prompt.commands = [command];
  const labels = () => prompt.menu.map(({ label }) => label);
  for (const letter of "/model ") prompt.key(letter, {} as Key, 40);
  expect(labels()).toEqual(["first"]);

  listed.unshift({ value: "firstly", description: "" });
  listed.push({ value: "second", description: "" });
  const before = changes;
  loading.resolve();
  await Bun.sleep(0);
  expect(labels()).toEqual(["firstly", "first", "second"]);
  expect(prompt.menu[prompt.selected].label).toBe("first");
  expect(changes).toBe(before + 1);

  for (const letter of "se") prompt.key(letter, {} as Key, 40);
  expect(labels()).toEqual(["second"]);
  expect(loads).toBe(1);
});

test("a model that needs an inference profile is asked for with its prefix", async () => {
  const asked: string[] = [];
  const answers: Record<string, [number, string]> = {
    plain: [200, "ok"],
    "global.new": [200, "ok"],
    "global.old": [404, "no such profile"],
    invalid: [400, "The messages are wrong."],
  };
  const send = withInferenceProfiles(
    Object.assign(
      async (_: unknown, init?: RequestInit) => {
        const { model, stream } = JSON.parse(String(init?.body));
        expect(stream).toBe(true);
        asked.push(model);
        const [status, text] = answers[model] ?? [
          400,
          `Invocation of model ID ${model} with on-demand throughput isn’t supported.`,
        ];
        return new Response(text, { status });
      },
      { preconnect: fetch.preconnect },
    ) as typeof fetch,
  );
  const request = async (model: string) => {
    asked.length = 0;
    const body = JSON.stringify({ model, stream: true });
    const response = await send("http://gateway/v1/messages", { body });
    return [response.status, await response.text(), [...asked]];
  };
  expect(await request("plain")).toEqual([200, "ok", ["plain"]]);
  expect(await request("new")).toEqual([200, "ok", ["new", "global.new"]]);
  expect(await request("new")).toEqual([200, "ok", ["global.new"]]);
  expect(await request("invalid")).toEqual([
    400,
    "The messages are wrong.",
    ["invalid"],
  ]);
  const [status, text, names] = await request("old");
  expect(status).toBe(400);
  expect(text).toContain("on-demand");
  expect(names).toEqual(["old", "global.old"]);
});
