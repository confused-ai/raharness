import { beforeEach, expect, test } from "bun:test";
import { replyTo } from "../src/cli/reply";
import { runHelper } from "../src/cli/work";
import { AgentChoice } from "../src/cli/agent-choice";
import { BUILT_IN_AGENTS } from "../src/agents/built-in";
import { delegateTool } from "../src/agents/delegate";
import { builtInTools, Toolbox } from "../src/tools";
import type { Tool } from "../src/tools/tool";
import { FIND_TOOLS, ToolLoader } from "../src/tools/tool-index";
import {
  answer,
  call,
  enterWorkspace,
  lastMessage,
  startModel,
  startTestWork,
  testConfig,
  toolNames,
} from "./support";
import { codeTasks, manyTools, tasks } from "./samples/many-tools";

const config = testConfig("http://localhost");
const everything = new Toolbox([...builtInTools, ...manyTools]);
const names = (tools: Toolbox) => tools.definitions.map(({ name }) => name);
const isBuiltIn = (name: string) => !name.includes("__") && name !== FIND_TOOLS;
const find = (tools: Toolbox, query: string) =>
  tools.execute(FIND_TOOLS, { query }, { timeoutMs: 1_000 });

beforeEach(enterWorkspace);

test("few tools are all sent, many only when there is a need", () => {
  const few = new Toolbox([...builtInTools, ...manyTools.slice(0, 5)]);
  expect(new ToolLoader().view(few, config)).toBe(few);

  const view = new ToolLoader().view(everything, config);
  expect(names(view)).toEqual([
    ...builtInTools.map(({ definition }) => definition.name),
    FIND_TOOLS,
  ]);
  expect(
    names(new ToolLoader().view(few, { ...config, maxVisibleTools: 4 })),
  ).toContain(FIND_TOOLS);

  // Few, but with long descriptions.
  const long = manyTools.slice(0, 5).map((tool) => ({
    ...tool,
    definition: { ...tool.definition, description: "x".repeat(30_000) },
  }));
  expect(names(new ToolLoader().view(new Toolbox(long), config))).toEqual([
    FIND_TOOLS,
  ]);
});

test("a message brings the right tools with it, for little", () => {
  const onlyMany = new Toolbox(manyTools);
  const allChars = JSON.stringify(onlyMany.definitions).length;
  let right = 0;
  let sentChars = 0;
  for (const [message, tool] of tasks) {
    const loader = new ToolLoader();
    const view = loader.view(onlyMany, config);
    if (loader.loadFor(message, view, 0).includes(tool)) right++;
    sentChars += JSON.stringify(view.definitions).length;
  }
  expect(manyTools).toHaveLength(200);
  expect(right / tasks.length).toBeGreaterThanOrEqual(0.95);
  expect(sentChars / tasks.length / allChars).toBeLessThan(0.1);

  const extra = codeTasks.flatMap((message) => {
    const loader = new ToolLoader();
    return loader.loadFor(message, loader.view(onlyMany, config), 0);
  });
  expect(extra.length).toBeLessThanOrEqual(2);
});

test("the model finds the others by what they do, or by name", async () => {
  const loader = new ToolLoader();
  const view = loader.view(everything, config);
  const [{ description }] = view.definitions.slice(-1);
  expect(description).toContain("- jira: search_issues, get_issue");

  expect(await find(view, "current weather")).toContain(
    "- maps__current_weather:",
  );
  const before = view.definitions;
  await find(view, "jira__assign_issue, set_topic");
  // What was sent before stays the same, so providers need not read it again.
  expect(view.definitions.slice(0, before.length)).toEqual(before);
  expect(names(view).slice(-2)).toEqual([
    "slack__set_topic",
    "jira__assign_issue",
  ]);
  await expect(find(view, "xylophone")).rejects.toThrow("- maps: geocode");
  expect(view.help("nothing")).not.toContain("stripe__create_coupon");
});

test("a long conversation is not sent again on a guess", () => {
  const loader = new ToolLoader();
  const view = loader.view(everything, config);
  const [[message]] = tasks;
  expect(loader.loadFor(message, view, 50_000)).toEqual([]);
  expect(loader.loadFor(message, view, 1_000)).not.toEqual([]);
  expect(loader.loadFor(message, view, 1_000)).toEqual([]);
});

test("a limit holds for loaded tools too, and a tool that is called is loaded", async () => {
  const loader = new ToolLoader(["slack__get_users", "gone__tool"]);
  const view = loader.view(everything, { ...config, maxVisibleTools: 6 });
  for (const { definition } of manyTools.slice(0, 8))
    await view.execute(definition.name, {}, { timeoutMs: 1_000 });
  expect(names(view).filter((name) => !isBuiltIn(name))).toEqual([
    FIND_TOOLS,
    ...manyTools.slice(2, 8).map(({ definition }) => definition.name),
  ]);
});

/** The usual agents, with 200 more tools. */
function withManyTools(work: ReturnType<typeof startTestWork>["work"]): void {
  const agents = new Map(BUILT_IN_AGENTS.map((agent) => [agent.name, agent]));
  const tools: Tool[] = [...builtInTools, delegateTool(agents), ...manyTools];
  work.choice = new AgentChoice(agents, tools, () => undefined);
}

test("in a conversation, tools come with a message or a search, are approved as usual, and stay", async () => {
  using model = startModel([
    call("jira__create_issue", { summary: "Export is broken" }),
    call(FIND_TOOLS, { query: "post slack message" }),
    call("slack__post_message", { text: "On it" }),
    answer("Done."),
    answer("You are welcome."),
  ]);
  using started = startTestWork(model.url);
  const { work, approvals } = started;
  withManyTools(work);
  await replyTo("create a jira bug for the broken export", work);

  const sent = model.requests.map(toolNames);
  expect(sent[0]).toContain("jira__create_issue");
  expect(sent[0]).not.toContain("slack__post_message");
  expect(sent[2]).toContain("slack__post_message");
  expect(sent[2].slice(0, sent[0].length)).toEqual(sent[0]);
  expect(lastMessage(model.requests[1])).toContain("create_issue got");
  expect(approvals).toEqual([
    "jira__create_issue, for the user",
    "slack__post_message, for the user",
  ]);

  await replyTo("thanks", work);
  expect(toolNames(model.requests[4])).toEqual(sent[3]);
});

test("a helper gets the tools that fit its task", async () => {
  using model = startModel([answer("Sunny.")]);
  using started = startTestWork(model.url);
  const { work } = started;
  withManyTools(work);
  const { active } = work.choice;
  await runHelper(
    active,
    active.tools.tools,
    "get the current weather for Lisbon",
    work,
  );
  expect(toolNames(model.requests[0])).toContain("maps__current_weather");
  expect(toolNames(model.requests[0]).length).toBeLessThan(25);
});
