import { expect, test } from "bun:test";
import { join } from "node:path";
import { newConversation } from "../src/agent/history";
import { runAgentTurn } from "../src/agent/turn";
import { TurnFiles } from "../src/agent/turn-files";
import { BUILT_IN_AGENTS } from "../src/agents/built-in";
import { delegateTool } from "../src/agents/delegate";
import { goalIn, pursueGoal } from "../src/cli/goal";
import { replyTo } from "../src/cli/reply";
import { Memory } from "../src/storage/memory";
import { totalTokens } from "../src/usage";
import {
  answer,
  call,
  enterWorkspace,
  lastMessage,
  start,
  startModel,
  startTestWork,
  stop,
  textBlock,
  toolBlock,
  toolNames,
} from "./support";

test("read-only helpers work side by side, each with a clean conversation", async () => {
  await enterWorkspace();
  let working = 0;
  let mostAtOnce = 0;
  using model = startModel((request) => {
    const last = lastMessage(request);
    if (last.includes("tool_result")) return answer("Both agree.", 1);
    if (last.includes("the question")) {
      const task = (agent: string, index: number) =>
        toolBlock("delegate", { agent, task: `part ${index}` }, index);
      return [
        start({ input_tokens: 10 }) +
          task("research", 0) +
          task("coding", 1) +
          stop("tool_use"),
      ];
    }
    working++;
    mostAtOnce = Math.max(mostAtOnce, working);
    setTimeout(() => working--, 40);
    return [
      start({ input_tokens: 100 }),
      ...Array<string>(4).fill(": wait\n\n"),
      textBlock(`Found in ${last.includes("part 0") ? "zero" : "one"}`) +
        stop("end_turn"),
    ];
  });
  using setup = startTestWork(model.url);
  const turn = await replyTo("the question", setup.work);

  expect(turn!.text).toBe("Both agree.");
  expect(mostAtOnce).toBe(2);
  const [main, ...others] = model.requests;
  const helpers = others.slice(0, 2);
  expect(toolNames(main)).toContain("delegate");
  for (const helper of helpers) {
    expect(helper.messages).toHaveLength(1);
    expect(toolNames(helper).sort()).toEqual([
      "calculate",
      "code_map",
      "fetch_url",
      "read_file",
      "search_files",
    ]);
    expect(JSON.stringify(helper.messages)).not.toContain("the question");
  }
  const results = lastMessage(others[2]);
  expect(results.indexOf("Found in zero")).toBeGreaterThan(-1);
  expect(results.indexOf("Found in one")).toBeGreaterThan(
    results.indexOf("Found in zero"),
  );
  // The helpers' tokens count, but their messages are not kept.
  expect(totalTokens(turn!.conversation.usage)).toBe(211);
  expect(setup.work.session.conversation.messages).toHaveLength(4);
});

test("a helper with full access still asks, and cannot start other agents", async () => {
  await enterWorkspace();
  using model = startModel([
    call("delegate", { agent: "coding", task: "write", full_access: true }),
    call("write_file", { path: "a.txt", content: "a" }),
    answer("Written."),
    answer("Done."),
  ]);
  using setup = startTestWork(model.url);
  await replyTo("go", setup.work);
  expect(await Bun.file("a.txt").text()).toBe("a");
  expect(setup.approvals).toHaveLength(1);
  expect(setup.approvals[0]).toEndWith("for coding");
  expect(toolNames(model.requests[1])).toContain("write_file");
  expect(toolNames(model.requests[1])).not.toContain("delegate");
});

test("agents that change things run one after another", async () => {
  await enterWorkspace();
  const task = (task: string) => ({ agent: "coding", task, full_access: true });
  using model = startModel([
    [
      toolBlock("delegate", task("task one")) +
        toolBlock("delegate", task("task two"), 1) +
        stop("tool_use"),
    ],
    call("write_file", { path: "a.txt", content: "a" }),
    answer("One is done."),
    answer("Two is done."),
    answer("ok"),
  ]);
  using setup = startTestWork(model.url);
  await replyTo("go", setup.work);
  expect(model.requests).toHaveLength(5);
  // The first agent makes both of its requests before the second one starts.
  const asked = model.requests
    .slice(1, 4)
    .map((request) => JSON.stringify(request.messages[0]));
  expect(asked[0]).toContain("task one");
  expect(asked[1]).toContain("task one");
  expect(asked[2]).toContain("task two");
  const results = JSON.stringify(model.requests[4].messages.at(-1));
  expect(results).toContain("One is done.");
  expect(results).toContain("Two is done.");
});

test("all agents share one token limit", async () => {
  await enterWorkspace();
  using model = startModel([
    call("delegate", { agent: "research", task: "x" }, 50),
    call("calculate", { expression: "1+1" }, 60),
    answer("never asked for"),
  ]);
  using setup = startTestWork(model.url, { limit: 100 });
  const turn = await replyTo("go", setup.work);
  expect(turn?.stopReason).toBe("max_turn_tokens");
  expect(model.requests).toHaveLength(2);
  const { messages, usage } = setup.work.session.conversation;
  expect(JSON.stringify(messages)).toContain(
    "[The agent stopped early: max_turn_tokens]",
  );
  expect(totalTokens(usage)).toBe(110);
});

test("without other agents, delegating fails with a clear message", async () => {
  await enterWorkspace();
  const agents = new Map(BUILT_IN_AGENTS.map((agent) => [agent.name, agent]));
  const tool = delegateTool(agents);
  await expect(
    tool.run({ agent: "research", task: "x" }, { timeoutMs: 1 }),
  ).rejects.toThrow("not available");
  await expect(
    tool.run({ agent: "nobody", task: "x" }, { timeoutMs: 1 }),
  ).rejects.toThrow("must be the name of an agent");
});

test("recognizes a goal", () => {
  expect(goalIn("/goal all tests\npass")).toBe("all tests\npass");
  expect(goalIn("/GOAL")).toBe("");
  expect(goalIn("/goals x")).toBeUndefined();
  expect(goalIn("my /goal x")).toBeUndefined();
});

test("works on a goal until the reviewer confirms it", async () => {
  await enterWorkspace();
  using model = startModel([
    answer("I think it works.", 1),
    call(
      "give_verdict",
      { result: "not_reached", findings: "b.txt missing" },
      10,
    ),
    answer("", 10),
    answer("Added b.txt.", 1),
    call("give_verdict", { result: "reached", findings: "All there" }, 10),
    answer("", 10),
  ]);
  using setup = startTestWork(model.url);
  expect(await pursueGoal("write a and b", setup.work)).toBe(true);

  expect(model.requests).toHaveLength(6);
  const [, firstReview, , secondRound, secondReview] = model.requests;
  expect(toolNames(firstReview).sort()).toEqual([
    "calculate",
    "check_command",
    "code_map",
    "fetch_url",
    "give_verdict",
    "read_file",
    "run_command",
    "search_files",
  ]);
  expect(lastMessage(firstReview)).toContain("write a and b");
  expect(lastMessage(firstReview)).toContain("I think it works.");
  expect(lastMessage(secondRound)).toContain("b.txt missing");
  // Each review starts fresh.
  expect(secondReview.messages).toHaveLength(1);
  const { messages, usage } = setup.work.session.conversation;
  expect(messages).toHaveLength(4);
  expect(totalTokens(usage)).toBe(42);
});

test("a goal stops without a verdict, when it needs the user, and after five rounds", async () => {
  await enterWorkspace();
  const requestsFor = async (review: () => string[]) => {
    using model = startModel((request) =>
      toolNames(request).includes("give_verdict") &&
      request.messages.length === 1
        ? review()
        : answer("ok"),
    );
    using setup = startTestWork(model.url);
    expect(await pursueGoal("x", setup.work)).toBe(false);
    return model.requests.length;
  };
  const verdict = (result: string) => () =>
    call("give_verdict", { result, findings: "f" });
  expect(await requestsFor(() => answer("[VERIFIED] reached"))).toBe(2);
  expect(await requestsFor(verdict("needs_user"))).toBe(3);
  expect(await requestsFor(verdict("not_reached"))).toBe(15);
});

test("stopping during the check ends the goal", async () => {
  await enterWorkspace();
  const controller = new AbortController();
  using model = startModel((request) => {
    if (!toolNames(request).includes("give_verdict")) return answer("ok");
    setTimeout(() => controller.abort(), 20);
    return Array<string>(100).fill(": wait\n\n");
  });
  using setup = startTestWork(model.url, { signal: controller.signal });
  await pursueGoal("x", setup.work);
  expect(model.requests).toHaveLength(2);
});

test("the memory is part of what the model is told", async () => {
  await enterWorkspace();
  using model = startModel([answer("ok")]);
  await runAgentTurn(model.config(), newConversation(), "hi", {
    memory: new Memory(["- Prefers metric units"]).prompt,
  });
  expect(JSON.stringify(model.requests[0].system)).toContain(
    "asked you to remember:\\n- Prefers metric units",
  );
});

const editing = (task: string, changes: string[]) => ({
  agent: "coding",
  task,
  changes,
});

/** Starts two agents at once, and tells how many of them worked at the same time. */
async function editTogether(first: string[], second: string[]) {
  let working = 0;
  let mostAtOnce = 0;
  using model = startModel((request) => {
    const whole = JSON.stringify(request.messages);
    if (whole.includes("split it"))
      return lastMessage(request).includes("tool_result")
        ? answer("Both done.")
        : [
            toolBlock("delegate", editing("part one", first)) +
              toolBlock("delegate", editing("part two", second), 1) +
              stop("tool_use"),
          ];
    if (lastMessage(request).includes("tool_result")) {
      working--;
      return answer("Written.");
    }
    working++;
    mostAtOnce = Math.max(mostAtOnce, working);
    const name = whole.includes("part one") ? "one" : "two";
    return [
      start({ input_tokens: 1 }),
      ...Array<string>(4).fill(": wait\n\n"),
      toolBlock("write_file", { path: `src/${name}.ts`, content: name }) +
        stop("tool_use"),
    ];
  });
  using setup = startTestWork(model.url);
  await replyTo("split it", setup.work);
  return { mostAtOnce, requests: model.requests, approvals: setup.approvals };
}

test("agents that change different files work side by side", async () => {
  await enterWorkspace();
  const { mostAtOnce, requests, approvals } = await editTogether(
    ["src/one.ts"],
    ["src/two.ts", "test"],
  );
  expect(mostAtOnce).toBe(2);
  expect(await Bun.file("src/one.ts").text()).toBe("one");
  expect(await Bun.file("src/two.ts").text()).toBe("two");
  // Their changes are asked about like any other.
  expect(approvals).toHaveLength(2);
  const helper = requests.find((request) =>
    JSON.stringify(request.messages).includes("part two"),
  )!;
  const names = toolNames(helper);
  expect(names).toContain("edit_file");
  expect(names).not.toContain("run_command");
  expect(names).not.toContain("delegate");
  expect(JSON.stringify(helper.system)).toContain("src/two.ts, test");
});

test("agents that may change the same file work one after another", async () => {
  await enterWorkspace();
  const { mostAtOnce } = await editTogether(["src"], ["src/two.ts"]);
  expect(mostAtOnce).toBe(1);
  expect(await Bun.file("src/two.ts").text()).toBe("two");
});

test("an agent cannot change files that it was not given", async () => {
  await enterWorkspace();
  using model = startModel([
    call("delegate", editing("write", ["src"])),
    call("write_file", { path: "src/../other.ts", content: "x" }),
    answer("I could not."),
    answer("ok"),
  ]);
  using setup = startTestWork(model.url);
  await replyTo("go", setup.work);
  expect(await Bun.file("other.ts").exists()).toBe(false);
  // Nobody is asked about it.
  expect(setup.approvals).toHaveLength(0);
  expect(lastMessage(model.requests[2])).toContain("you may only change src");
});

test("what an agent may change must be in the workspace", async () => {
  await enterWorkspace();
  using model = startModel([
    call("delegate", editing("write", ["../elsewhere"])),
    answer("ok"),
  ]);
  using setup = startTestWork(model.url);
  await replyTo("go", setup.work);
  expect(lastMessage(model.requests[1])).toContain("must stay inside");
});
