import { expect, test } from "bun:test";
import { join } from "node:path";
import { checkModel, CHECK_TASKS } from "../src/agent/model-check";
import { Spending } from "../src/agent/spending";
import { modelKey, profileOf, useCheck } from "../src/model/profile";
import { loadModelChecks } from "../src/storage/model-checks";
import type { HarnessConfig } from "../src/types";
import {
  enterWorkspace,
  startCli,
  startModel,
  stop,
  textBlock,
  toolBlock,
} from "./support";

const say = (text: string) => [textBlock(text) + stop("end_turn", 1)];
const call = (...inputs: Record<string, unknown>[]) => [
  inputs.map((input, index) => toolBlock("read_file", input, index)).join("") +
    stop("tool_use", 1),
];

/** Answers the tasks well, but forgets what is further back than its window. */
function startSmallModel(window: number, readA = call({ path: "notes.txt" })) {
  return startModel((request) => {
    const all = JSON.stringify(request.messages);
    if (all.includes("code word"))
      return say(all.length / 4 > window ? "I do not know." : "4817-Falcon");
    if (all.includes("notes.txt")) return readA;
    if (all.includes("app.log"))
      return call({ path: "app.log", offset: 300, limit: 20 });
    if (all.includes("a.txt"))
      return call({ path: "a.txt" }, { path: "b.txt" });
    if (all.includes("File not found")) return call({ path: "./server.toml" });
    return say("It is port 4817.");
  });
}
const unknown = (url: string): Partial<HarnessConfig> => ({
  baseUrl: url,
  model: `tiny-${crypto.randomUUID()}`,
});
const check = (config: HarnessConfig, onResult?: () => void) =>
  checkModel(config, { spending: new Spending(1_000_000), onResult });

test("a model that does everything passes all tasks", async () => {
  using model = startSmallModel(100_000);
  const config = model.config(unknown(model.url));
  expect(profileOf(config).source).toBe("default");
  const spending = new Spending(1_000_000);
  const seen: string[] = [];
  const result = await checkModel(config, {
    spending,
    onResult: (task, passed) => seen.push(`${task}: ${passed}`),
  });
  expect(result).toEqual({
    passed: CHECK_TASKS,
    writesCalls: false,
    contextTokens: 32_000,
  });
  expect(seen).toEqual(CHECK_TASKS.map((task) => `${task}: true`));
  expect(model.requests).toHaveLength(7);
  expect(spending.total.outputTokens).toBe(7);
});

test("measures the window of a server that silently shortens", async () => {
  // The fake server counts no tokens, so the careful guess applies.
  using model = startSmallModel(5_000);
  const config = model.config(unknown(model.url));
  const result = await check(config);
  expect(result.passed).toEqual(CHECK_TASKS.slice(0, -1));
  expect(result.contextTokens).toBe(8_000);

  useCheck(config, { checkedAt: "", ...result });
  expect(profileOf(config)).toMatchObject({
    contextTokens: 8_000,
    source: "check",
  });
  // The next check starts from the top again.
  expect((await check(config)).contextTokens).toBe(8_000);
});

test("a model that forgets at once tells nothing about its window", async () => {
  using model = startSmallModel(100);
  const result = await check(model.config(unknown(model.url)));
  expect(result.contextTokens).toBeUndefined();
  expect(result.passed).toEqual(CHECK_TASKS.slice(0, -1));
});

test("notices calls that are written into the text", async () => {
  using model = startSmallModel(
    100_000,
    say(
      '<tool_call>{"name": "read_file", "arguments": {"path": "notes.txt"}}</tool_call>',
    ),
  );
  const config = model.config(unknown(model.url));
  expect(await check(config)).toMatchObject({
    passed: CHECK_TASKS,
    writesCalls: true,
    toolCalls: "text",
  });
});

test("one failure alone does not count, and a known window stays", async () => {
  let isFirst = true;
  using good = startSmallModel(100_000);
  using model = startModel(() => {
    if (!isFirst) return undefined;
    isFirst = false;
    return say("Which file?");
  });
  // Fails for good once the model cannot be asked: that is not its fault.
  await expect(check(model.config(unknown(model.url)))).rejects.toThrow();
  expect(model.requests).toHaveLength(2);

  const result = await check(good.config());
  expect(result.contextTokens).toBeUndefined();
});

test("/model check shows the result and keeps it", async () => {
  const workspace = await enterWorkspace();
  using model = startSmallModel(100_000);
  const { cli, output, problems } = startCli(model.url, workspace, [
    "/model check",
    "/usage",
    "/exit",
  ]);
  const text = await output;
  expect(await problems).toBe("");
  expect(await cli.exited).toBe(0);
  expect(text).toContain("✓ calls a tool");
  expect(text).toContain("6 of 6 tasks passed.");
  expect(model.requests).toHaveLength(7);
  const saved = loadModelChecks(
    join(workspace, ".raharness", "raharness-models.json"),
  );
  expect(Object.values(saved)).toMatchObject([{ passed: CHECK_TASKS }]);
  expect(Object.keys(saved)[0]).toContain(modelKey(model.config()).slice(0, 9));
});
