import { expect, test } from "bun:test";
import { join } from "node:path";
import { Spending } from "../src/agent/spending";
import { runAgentTurn } from "../src/agent/turn";
import { newConversation } from "../src/agent/history";
import { costLimitProblem, describeCosts } from "../src/cli/costs";
import { loadConfig } from "../src/config";
import { parsePrices, priceOf, withCost } from "../src/model/prices";
import { PROVIDER_NAMES } from "../src/model/providers";
import { CostStore, dayOf } from "../src/storage/cost-store";
import {
  addUsage,
  formatCost,
  formatUsage,
  noUsage,
  unpricedTokens,
  usageSince,
  type Usage,
} from "../src/usage";
import {
  answer,
  call,
  enterWorkspace,
  startCli,
  startModel,
  testConfig,
} from "./support";

const used = (inputTokens: number, more: Partial<Usage> = {}): Usage => ({
  ...noUsage(),
  inputTokens,
  ...more,
});
const priced = (model: string, prices = "") => {
  const [provider] = model.split(":");
  const key = `${provider.toUpperCase()}_API_KEY`;
  return loadConfig({ AI_MODEL: model, [key]: "key", MODEL_PRICES: prices });
};

test("the price depends on the model, its provider and the size of the request", () => {
  const config = testConfig("http://localhost:1");
  expect(priceOf(config)).toEqual({
    input: 0.1,
    output: 0.5,
    cacheRead: 0.01,
    cacheWrite: 0.125,
  });
  // Longer requests cost more, and all of their tokens do.
  expect(priceOf(config, 100_000)?.input).toBe(0.1);
  expect(priceOf(config, 100_001)?.input).toBe(0.5);
  // With a date in its name it is still the same model.
  const dated = { ...config, model: "global.anthropic.claude-haiku-5-5-v1:0" };
  expect(priceOf(dated)).toEqual(priceOf(config));

  expect(priceOf(priced("ollama:qwen3"))?.input).toBe(0);
  expect(priceOf(priced("ollama:qwen3:cloud"))).toBeUndefined();
  expect(priceOf({ ...config, model: "some-model" })).toBeUndefined();
  expect(priceOf({ ...config, model: "constructor" })).toBeUndefined();
});

test("what a request costs counts the cache at its own price", () => {
  const usage = withCost(
    used(1_000, {
      outputTokens: 2_000,
      cacheReadTokens: 50_000,
      cacheWriteTokens: 4_000,
    }),
    testConfig("http://localhost:1"),
  );
  expect(usage.cost).toBeCloseTo(0.0001 + 0.001 + 0.0005 + 0.0005, 10);
});

test("the user can say what a model costs", () => {
  expect(parsePrices("a=1/2, b:x = 3/4/0.3/5")).toEqual(
    new Map([
      ["a", { input: 1, output: 2, cacheRead: 1, cacheWrite: 1 }],
      ["b:x", { input: 3, output: 4, cacheRead: 0.3, cacheWrite: 5 }],
    ]),
  );
  for (const wrong of ["a", "a=1", "=1/2", "a=1/", "a=1/-2", "a=x/2"])
    expect(() => parsePrices(wrong)).toThrow("MODEL_PRICES cannot be read");
  // It comes before the list, also for other models that are used.
  const config = priced("openai:gpt-mine", "gpt-mine=1/2,openai:other=3/4");
  expect(priceOf(config)?.output).toBe(2);
  expect(priceOf({ ...config, model: "other" })?.output).toBe(4);
});

test("the list has prices for every service that charges", async () => {
  const { models } = await Bun.file(
    join(import.meta.dir, "../src/model/prices.json"),
  ).json();
  const free = ["ollama", "lmstudio", "openai-compatible"];
  expect(Object.keys(models).sort()).toEqual(
    PROVIDER_NAMES.filter((name) => !free.includes(name)).sort(),
  );
});

test("sums say how much of them has no known price", () => {
  const known = used(10, { cost: 0.5 });
  const unknown = used(30);
  expect(addUsage(unknown, unknown)).toEqual(used(60));
  expect(addUsage(known, known)).toEqual(used(20, { cost: 1 }));
  const mixed = addUsage(known, unknown);
  expect(mixed).toEqual(used(40, { cost: 0.5, unpricedTokens: 30 }));
  expect(usageSince(unknown, mixed)).toEqual(known);
  expect(usageSince(known, mixed)).toEqual(unknown);
  // A model that costs nothing is known, too.
  expect(unpricedTokens(addUsage(noUsage(), used(5, { cost: 0 })))).toBe(0);

  expect(formatUsage(known)).toEndWith("0 out, $0.50");
  expect(formatUsage(mixed)).toEndWith("0 out, at least $0.50");
  expect(formatUsage(unknown)).toEndWith("0 out");
  expect([0.00001, 0.00123, 0.0456, 0.5, 12.345].map(formatCost)).toEqual([
    "less than $0.0001",
    "$0.0012",
    "$0.046",
    "$0.50",
    "$12.35",
  ]);
});

test("each day has its own sum, which all processes share", async () => {
  const file = join(await enterWorkspace(), "folder", "costs.db");
  let now = new Date(2026, 4, 31, 23, 59);
  const one = new CostStore(file, () => now);
  const other = new CostStore(file, () => now);
  one.add(used(1, { cost: 1 }));
  other.add(used(1, { cost: 0.5 }));
  one.add(used(1));
  expect([one.today, other.today, one.thisMonth]).toEqual([1.5, 1.5, 1.5]);
  now = new Date(2026, 5, 1, 0, 1);
  one.add(used(1, { cost: 2 }));
  expect([one.today, one.thisMonth]).toEqual([2, 2]);
  now = new Date(2026, 5, 2);
  expect([one.today, one.thisMonth]).toEqual([0, 2]);
  expect(dayOf(now)).toBe("2026-06-02");
  one.close();
  other.close();
  // It must not cost the user the reply that was already paid for.
  expect(() => one.add(used(1, { cost: 1 }))).not.toThrow();
});

test("limits in dollars end the work in order", () => {
  const spending = new Spending(1_000_000, { turnCost: 1 });
  spending.add(used(1, { cost: 0.8 }));
  expect(spending.nearlyUsedUp).toBeUndefined();
  spending.add(used(1, { cost: 0.15 }));
  expect(spending.nearlyUsedUp).toBe("max_turn_cost");
  expect(() => spending.check()).not.toThrow();
  spending.add(used(1, { cost: 0.1 }));
  expect(() => spending.check()).toThrow("Reached MAX_TURN_COST ($1.00");

  const day = { today: 4, add: () => undefined };
  const today = new Spending(1_000_000, { dayCost: 5, day });
  expect(today.nearlyUsedUp).toBeUndefined();
  day.today = 5;
  expect(today.nearlyUsedUp).toBe("max_day_cost");
  expect(() => today.check()).toThrow("/settings max_day_cost");
});

test("a turn stops at its limit in dollars and still reports", async () => {
  await enterWorkspace();
  using model = startModel([
    call("calculate", { expression: "1+1" }, 95_000),
    answer("It is 2."),
  ]);
  const config = model.config({ maxTurnCost: 0.01 });
  const turn = await runAgentTurn(config, newConversation(), "Work.");
  expect(turn).toMatchObject({ stopReason: "max_turn_cost", text: "It is 2." });
  expect(turn.conversation.usage.cost).toBeCloseTo(0.0095, 6);
  expect(JSON.stringify(model.requests[1])).toContain(
    "the money allowed for one message is used up",
  );
});

test("a limit that leaves something out says so", () => {
  const config = testConfig("http://localhost:1");
  const day = { today: 0, thisMonth: 0, add: () => undefined };
  const unknown = { ...config, model: "mystery" };
  expect(costLimitProblem(unknown, day)).toBeUndefined();
  expect(costLimitProblem({ ...config, maxTurnCost: 1 }, day)).toBeUndefined();
  expect(
    costLimitProblem({ ...config, maxTurnCost: 1, judge: unknown }, day),
  ).toContain("mystery");
  expect(costLimitProblem({ ...config, maxDayCost: 1 }, undefined)).toContain(
    "no effect",
  );
  expect(describeCosts(used(5), unknown, day)).toContain(
    "MODEL_PRICES=mystery=",
  );
});

test("the limit for a day holds over conversations, and /usage shows it", async () => {
  const workspace = await enterWorkspace();
  using model = startModel([answer("First.", 90_000), answer("Never.")]);
  const run = async (...lines: string[]) => {
    const { cli, output, problems } = startCli(
      model.url,
      workspace,
      [...lines, "/exit"],
      [],
      { MAX_DAY_COST: "0.01" },
    );
    const text = await output;
    await cli.exited;
    return text + (await problems);
  };
  expect(await run("Hello", "/usage")).toContain(
    "$0.009 of $0.01 (MAX_DAY_COST) today, $0.009 this month",
  );
  const store = new CostStore(
    join(workspace, ".raharness", "raharness-costs.db"),
  );
  store.add(used(1, { cost: 0.002 }));
  store.close();
  const text = await run("Again");
  expect(text).toContain("Reached MAX_DAY_COST ($0.01 a day");
  expect(text).not.toContain("Never.");
  expect(model.requests).toHaveLength(1);
});
