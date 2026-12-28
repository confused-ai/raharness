import { expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { newConversation } from "../src/agent/history";
import { runAgentTurn } from "../src/agent/turn";
import { BUILT_IN_AGENTS } from "../src/agents/built-in";
import { loadAgents } from "../src/agents/load";
import { AgentChoice } from "../src/cli/agent-choice";
import { settingChoices, settingsCommand } from "../src/cli/settings-command";
import { loadConfig } from "../src/config";
import { builtInTools, Toolbox } from "../src/tools";
import {
  enterWorkspace,
  start,
  startModel,
  stop,
  testConfig,
  textBlock,
} from "./support";

const env = { AUTH_TOKEN: "t", BASE_URL: "http://localhost" };
const agents = new Map(BUILT_IN_AGENTS.map((agent) => [agent.name, agent]));

function startChoice() {
  Object.assign(Bun.env, env, { AI_MODEL: "some-model" });
  const choice = new AgentChoice(agents, builtInTools, () => undefined);
  return { choice, run: (input: string) => settingsCommand(input, choice) };
}

test("the model's settings are read and checked", () => {
  const { modelSettings } = loadConfig({
    ...env,
    EFFORT: "high",
    TEMPERATURE: "0.3",
    TOP_P: "0.9",
    SEED: "7",
  });
  expect(modelSettings).toMatchObject({
    reasoning: "high",
    temperature: 0.3,
    topP: 0.9,
    seed: 7,
  });
  expect(loadConfig(env).modelSettings).toEqual({});
  expect(() => loadConfig({ ...env, TEMPERATURE: "hot" })).toThrow(
    "TEMPERATURE",
  );
  expect(() => loadConfig({ ...env, EFFORT: "huge" })).toThrow("EFFORT");
});

test("settings reach the model, and unsupported ones are reported", async () => {
  await enterWorkspace();
  using model = startModel([
    [start({ input_tokens: 1 }) + textBlock("ok") + stop("end_turn")],
  ]);
  const warnings: string[] = [];
  const config = loadConfig({
    AUTH_TOKEN: "t",
    BASE_URL: model.url,
    AI_MODEL: "some-model",
    TEMPERATURE: "0.3",
    SEED: "7",
  });
  await runAgentTurn(config, newConversation(), "hi", {
    tools: new Toolbox([]),
    onWarning: (warning) => warnings.push(warning),
  });
  expect(model.requests[0]).toMatchObject({ temperature: 0.3 });
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("seed");
});

test("commands change settings for the session, and take them back", () => {
  const { choice, run } = startChoice();
  expect(run("/effort high")).toContain("effort is now high");
  expect(run("/temperature 0.2")).toContain("0.2");
  expect(run("/settings max_tokens 9000")).toContain("9000");
  expect(choice.active.config).toMatchObject({
    maxTokens: 9000,
    modelSettings: { reasoning: "high", temperature: 0.2 },
  });
  expect(choice.changedModelSettings()).toContain("effort high");

  // A mistake changes nothing.
  expect(run("/temperature very")).toContain("TEMPERATURE");
  expect(run("/settings nonsense 1")).toContain("no setting");
  expect(choice.active.config.modelSettings.temperature).toBe(0.2);

  run("/temperature default");
  expect(choice.active.config.modelSettings).toEqual({ reasoning: "high" });
  run("/settings reset");
  expect(choice.active.config.modelSettings).toEqual({});
  expect(run("/model other-model")).toContain("other-model");
  expect(choice.active.config.model).toBe("other-model");
  run("/model default");
  expect(choice.active.config.model).toBe("some-model");
  expect(run("/agent coding")).toBeUndefined();
});

test("the menu puts a typed value first", () => {
  const { choice } = startChoice();
  const [first] = settingChoices(choice, "temperature 0.35");
  expect(first).toMatchObject({ value: "temperature 0.35", label: "0.35" });
  expect(settingChoices(choice, "")[0]).toMatchObject({
    value: "effort",
    continues: true,
  });
});

test("an agent's file can set the model's settings", async () => {
  const folder = `${await enterWorkspace()}/agents`;
  await mkdir(folder);
  const file = (extra: string) =>
    `---\ndescription: d\n${extra}\n---\nDo things.`;
  await Bun.write(`${folder}/calm.md`, file("effort: low\ntemperature: 0"));
  await Bun.write(`${folder}/wrong.md`, file("temperature: warm"));
  const loaded = await loadAgents(folder);
  expect(loaded.agents.get("calm")!.settings).toMatchObject({ effort: "low" });
  expect(loaded.agents.has("wrong")).toBe(false);
  expect(loaded.problems.join()).toContain("wrong.md");
  expect(testConfig("http://localhost").modelSettings).toEqual({});
});
