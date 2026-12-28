import { beforeEach, expect, test } from "bun:test";
import {
  historyLimits,
  learnOverflow,
  learnTokenSize,
  type HistoryLimits,
} from "../src/agent/budget";
import {
  CLEARED_TOOL_RESULT,
  compactTurn,
  isClearedText,
} from "../src/agent/compaction";
import {
  buildContext,
  historySize,
  newConversation,
  summaryCutoff,
  summaryRequest,
  withSummary,
} from "../src/agent/history";
import { runAgentTurn } from "../src/agent/turn";
import { ModelError } from "../src/model/errors";
import { learnProfile, profileOf } from "../src/model/profile";
import type {
  HarnessConfig,
  Message,
  ToolUseBlock,
  UserMessage,
} from "../src/types";
import { noUsage } from "../src/usage";
import {
  enterWorkspace,
  startModel,
  stop,
  testConfig,
  textBlock,
  toolBlock,
} from "./support";

beforeEach(async () => void (await enterWorkspace()));

/** What is learned is kept for each model, so every test needs its own. */
const smallModel = (contextTokens = 8_000): HarnessConfig => ({
  ...testConfig("http://localhost:1"),
  model: `small-${crypto.randomUUID()}`,
  contextTokens,
});
const limits = (
  maxHistoryChars: number,
  maxHistoryMessages = 400,
): HistoryLimits => ({ maxHistoryChars, maxHistoryMessages });

let calls = 0;
const step = (
  name: string,
  input: Record<string, unknown>,
  ...outputs: string[]
): Message[] => {
  const blocks = outputs.map((): ToolUseBlock => ({
    type: "tool_use",
    id: `call-${calls++}`,
    name,
    input,
  }));
  return [
    { role: "assistant", content: blocks },
    {
      role: "user",
      content: outputs.map((content, index) => ({
        type: "tool_result",
        tool_use_id: blocks[index].id,
        content,
      })),
    },
  ];
};
const sent = (messages: Message[]): string => JSON.stringify(messages);

/** Every call has its result right after it, as the providers demand. */
function expectPairs(messages: Message[]): void {
  messages.forEach(({ role, content }, index) => {
    if (role !== "assistant") return;
    const ids = content.flatMap((block) =>
      block.type === "tool_use" ? [block.id] : [],
    );
    const results = messages[index + 1]?.content as any[];
    expect(results.map(({ tool_use_id }) => tool_use_id)).toEqual(ids);
  });
}

test("the history gets what the window has left, up to the user's limit", () => {
  const large = historyLimits(smallModel(200_000), 7_000);
  expect(large.maxHistoryChars).toBe(300_000);
  // 6,000 tokens beside the reply, four characters each, a fifth in reserve.
  const small = historyLimits(smallModel(8_000), 7_000);
  expect(small.maxHistoryChars).toBe(12_200);
  expect(historyLimits(smallModel(8_000), 90_000).maxHistoryChars).toBe(2_000);
});

test("learns how many characters a token has, and only gets stricter", () => {
  const config = smallModel(32_000);
  const chars = () => historyLimits(config, 0).maxHistoryChars;
  const usage = (inputTokens: number) => ({ ...noUsage(), inputTokens });
  const before = chars();
  learnTokenSize(config, 3_000, usage(3_000));
  expect(chars()).toBe(before);
  learnTokenSize(config, 31_000, usage(10_000));
  expect(chars()).toBe(before * 0.75);
  learnTokenSize(config, 90_000, usage(10_000));
  expect(chars()).toBe(before * 0.75);
  learnTokenSize(config, 1_000, usage(10_000));
  expect(chars()).toBe(before * (1.5 / 4));
});

test("reads from an error what the window is, or else sends less", () => {
  const named = smallModel(128_000);
  const error = (contextTokens?: number) =>
    new ModelError("too long", { isTooLong: true, contextTokens });
  learnOverflow(named, 50_000, error(8_192));
  expect(profileOf(named)).toMatchObject({
    contextTokens: 8_192,
    maxOutputTokens: 2_048,
  });

  const unnamed = smallModel(32_000);
  learnOverflow(unnamed, 50_000, error());
  const { maxHistoryChars } = historyLimits(unnamed, 0);
  expect(maxHistoryChars).toBeLessThan(50_000 * 0.7);
  expect(maxHistoryChars).toBeGreaterThan(20_000);
});

test("clears old output first, then old inputs, and notes the state of the work", () => {
  const turn: Message[] = [
    { role: "user", content: "Rename foo to bar" },
    ...step("write_file", { path: "a.ts", content: "x".repeat(3_000) }, "ok"),
    ...step(
      "update_tasks",
      { tasks: [{ task: "Rename it", status: "in_progress" }] },
      "ok",
    ),
    ...step("read_file", { path: "b.ts" }, "y".repeat(3_000)),
    ...step("run_command", { command: "bun test" }, "exit code: 1\n1 fail"),
    ...step("read_file", { path: "c.ts" }, "z".repeat(3_500)),
  ];
  const before = structuredClone(turn);
  const compacted = compactTurn(turn, limits(8_000));
  expect(turn).toEqual(before);
  expect(compacted).toMatchObject({ clearedToolResults: 1, droppedSteps: 0 });
  expectPairs(compacted.messages);
  const text = sent(compacted.messages);
  expect(text).toContain(CLEARED_TOOL_RESULT);
  expect(text).not.toContain("x".repeat(300));
  expect(text).toContain('"path":"a.ts"');
  expect(text).toContain("z".repeat(3_500));
  const newest = compacted.messages.at(-1)?.content as any[];
  for (const known of [
    "The user's request: Rename foo to bar",
    "in_progress: Rename it",
    "Files changed in this turn: a.ts",
    "The last command that failed: bun test",
  ])
    expect(newest[0].content).toContain(known);
});

test("shortens the newest results only as far as needed", () => {
  const turn: Message[] = [
    { role: "user", content: "go" },
    ...step("read_file", { path: "a" }, "short", "x".repeat(9_000), "tail"),
  ];
  const { messages } = compactTurn(turn, limits(6_000));
  expect(historySize(messages)).toBeLessThanOrEqual(6_000);
  expect(historySize(messages)).toBeGreaterThan(5_000);
  const results = messages[2].content as any[];
  expect(results[0].content).toBe("short");
  expect(results[1].content).toContain("characters are not shown here");
});

test("a message that is too long for the model is cut in the middle", () => {
  const content = `START ${"x".repeat(50_000)} END`;
  const { messages } = compactTurn([{ role: "user", content }], limits(8_000));
  expect(historySize(messages)).toBeLessThan(5_000);
  expect(messages[0].content).toStartWith("START");
  expect(messages[0].content).toEndWith("END");
});

test("a long file that was added is cut too, and images stay", () => {
  const image = { label: "[Image 1]", mediaType: "image/png", data: "aGk=" };
  const request: Message = {
    role: "user",
    content: "Explain [File 1]",
    attachments: [
      { label: "[File 1]", text: `START ${"x".repeat(50_000)} END` },
      image,
    ],
  };
  const { messages } = compactTurn([request], limits(20_000));
  expect(historySize(messages)).toBeLessThanOrEqual(20_000);
  const [{ content, attachments }] = messages as UserMessage[];
  expect(content).toBe("Explain [File 1]");
  const [file, second] = attachments as any[];
  expect(file.text).toStartWith("START");
  expect(file.text).toEndWith("END");
  expect(second).toEqual(image);
});

test("a summary within a turn keeps the files of its request", () => {
  const request: Message = {
    role: "user",
    content: "go",
    attachments: [{ label: "[File 1]", text: "THE FILE" }],
  };
  const messages = [
    request,
    ...step("read_file", { path: "a" }, "a".repeat(5_000)),
    ...step("read_file", { path: "b" }, "b".repeat(5_000)),
  ];
  const cutoff = summaryCutoff(
    { ...newConversation(), messages },
    limits(8_000),
  );
  expect(cutoff).toBe(3);
  const context = buildContext(
    withSummary({ ...newConversation(), messages }, 3, "SUMMARY"),
    limits(8_000),
  );
  expect(context.messages[1]).toEqual(request);
});

test("consecutive requests of a long turn mostly start the same", () => {
  const messages: Message[] = [{ role: "user", content: "go" }];
  let previous: Message[] = [];
  let changes = 0;
  for (let index = 0; index < 60; index++) {
    messages.push(...step("read_file", { path: "a" }, "x".repeat(700)));
    const { messages: now } = compactTurn(messages, limits(12_000));
    expect(historySize(now)).toBeLessThanOrEqual(12_000);
    expectPairs(now);
    if (!Bun.deepEquals(now.slice(0, previous.length), previous)) changes++;
    previous = now;
  }
  expect(changes).toBeGreaterThan(3);
  expect(changes).toBeLessThan(12);
});

test("a summary can end within a long turn, whose request stays", () => {
  const messages: Message[] = [{ role: "user", content: "THE GOAL" }];
  let cutoff: number | undefined;
  while (cutoff === undefined) {
    messages.push(
      ...step("write_file", { path: `f${messages.length}` }, "ok".repeat(60)),
    );
    cutoff = summaryCutoff({ ...newConversation(), messages }, limits(8_000));
  }
  expect(messages[cutoff].role).toBe("assistant");
  expect(cutoff).toBeGreaterThan(1);
  expect(cutoff).toBeLessThan(messages.length - 1);

  const conversation = withSummary(
    { ...newConversation(), messages },
    cutoff,
    "WHAT HAPPENED",
  );
  const context = buildContext(conversation, limits(8_000));
  const [summary, request, ...steps] = context.messages;
  expect(sent([summary])).toContain("WHAT HAPPENED");
  expect(sent([summary])).toContain("Files changed in this turn: f1, f3");
  expect(request.content).toBe("THE GOAL");
  expect(steps).toEqual(messages.slice(cutoff));
  expect(summaryCutoff(conversation, limits(8_000))).toBeUndefined();
});

test("a long turn is summarized while all of its output is still there", () => {
  let conversation = newConversation();
  const add = (...messages: Message[]): void => {
    conversation = {
      ...conversation,
      messages: [...conversation.messages, ...messages],
    };
  };
  add({ role: "user", content: "go" });
  let summaries = 0;
  for (let index = 0; index < 30; index++) {
    add(...step("read_file", { path: `f${index}` }, `${index}`.repeat(2_000)));
    const cutoff = summaryCutoff(conversation, limits(14_000));
    if (cutoff !== undefined) {
      const { messages, summarizedCount } = conversation;
      const request = sent(
        summaryRequest(conversation, cutoff, limits(14_000)),
      );
      for (const { content } of messages.slice(summarizedCount, cutoff))
        for (const block of content as any[])
          if (block.type === "tool_result")
            expect(request).toContain(block.content);
      conversation = withSummary(conversation, cutoff, "s".repeat(2_000));
      summaries++;
    }
    const context = buildContext(conversation, limits(14_000));
    expect(context).toMatchObject({ clearedToolResults: 0, droppedSteps: 0 });
    expect(historySize(context.messages)).toBeLessThanOrEqual(14_000);
  }
  expect(summaries).toBeGreaterThan(3);
  expect(summaries).toBeLessThan(20);
});

test("a summary goes into the newest turn only if that is what is large", () => {
  const older: Message[] = [
    { role: "user", content: "before" },
    ...step("read_file", { path: "a" }, "a".repeat(3_000)),
    { role: "assistant", content: [{ type: "text", text: "Read it." }] },
  ];
  const newest = (chars: number): Message[] => [
    { role: "user", content: "now" },
    ...step("read_file", { path: "b" }, "b".repeat(chars)),
    ...step("read_file", { path: "c" }, "c".repeat(chars)),
  ];
  const cutoff = (...messages: Message[]) =>
    summaryCutoff({ ...newConversation(), messages }, limits(10_000));
  expect(cutoff(...older, ...newest(3_400))).toBe(older.length);
  expect(cutoff(...older, ...newest(4_500))).toBe(older.length + 3);
  // A summary of so little would not be shorter than what it replaces.
  const [request, ...large] = newest(9_500);
  const small = step("read_file", { path: "d" }, "d".repeat(300));
  expect(cutoff(request, ...small, ...large.slice(0, 2))).toBeUndefined();
});

test("a message in between does not push out the request before it", () => {
  const messages: Message[] = [
    { role: "user", content: "the first request" },
    ...step("read_file", { path: "a" }, "a".repeat(5_000)),
    ...step("read_file", { path: "b" }, "b".repeat(3_500)),
    { role: "user", content: "the message in between" },
  ];
  const conversation = { ...newConversation(), messages };
  const cutoff = summaryCutoff(conversation, limits(8_000))!;
  expect(cutoff).toBe(messages.length - 1);
  const request = JSON.stringify(
    summaryRequest(conversation, cutoff, limits(8_000)),
  );
  expect(request).toContain("the first request");
  // Without a summary, too, as long as there is room.
  expect(
    JSON.stringify(buildContext(conversation, limits(12_000)).messages),
  ).toContain("the first request");
});

test("knows a mark for removed text from a text that quotes it", () => {
  expect(isClearedText(CLEARED_TOOL_RESULT)).toBe(true);
  expect(isClearedText(`${CLEARED_TOOL_RESULT}\n`)).toBe(true);
  expect(isClearedText(`const A = 1;\n`.repeat(20) + CLEARED_TOOL_RESULT)).toBe(
    false,
  );
});

const isSummary = (messages: any[]): boolean =>
  JSON.stringify(messages.at(-1)).includes("Summarize the conversation so far");

for (const summaries of ["work", "fail"] as const)
  test(`200 steps fit a window of 8,000 tokens, if summaries ${summaries}`, async () => {
    let steps = 0;
    using model = startModel(({ messages }) => {
      if (isSummary(messages))
        return summaries === "work"
          ? [textBlock("Some files are written.") + stop("end_turn")]
          : [stop("end_turn")];
      steps++;
      if (steps > 200) return [textBlock("done") + stop("end_turn")];
      return [
        steps % 3 === 0
          ? toolBlock("write_file", {
              path: `out-${steps}.txt`,
              content: `${steps} `.repeat(500),
            }) + stop("tool_use")
          : toolBlock("read_file", { path: "big.txt", offset: steps }) +
            stop("tool_use"),
      ];
    });
    await Bun.write("big.txt", "some words in a line\n".repeat(5_000));
    const turn = await runAgentTurn(
      model.config({
        model: `long-${summaries}`,
        contextTokens: 8_000,
        maxAgentSteps: 250,
      }),
      newConversation(),
      "THE GOAL is to write files",
      { approveTool: async () => true },
    );
    expect(turn.text).toBe("done");
    expect(turn.conversation.messages).toHaveLength(402);
    expect(turn.conversation.messages[0].content).toStartWith("THE GOAL");
    // 6,000 tokens are left beside the reply, at about four characters each.
    for (const { system, tools, messages } of model.requests) {
      expect(JSON.stringify({ system, tools, messages }).length).toBeLessThan(
        24_000,
      );
      expect(JSON.stringify(messages)).toContain("THE GOAL");
    }
  }, 60_000);

test("sends less when the provider says that a request is too long", async () => {
  await Bun.write("big.txt", "word ".repeat(2_000));
  // The tools alone take 10,500 of these.
  const windowChars = 24_000;
  let refused = 0;
  using model = startModel((request) => {
    const { system, tools, messages } = request;
    if (JSON.stringify({ system, tools, messages }).length > windowChars) {
      refused++;
      return undefined;
    }
    return messages.length < 9
      ? [
          toolBlock("read_file", { path: "big.txt", limit: messages.length }) +
            stop("tool_use"),
        ]
      : [textBlock("done") + stop("end_turn")];
  }, "prompt is too long");
  const turn = await runAgentTurn(
    model.config({ model: "smaller-than-it-says" }),
    newConversation(),
    "go",
  );
  expect(turn.text).toBe("done");
  expect(refused).toBeGreaterThan(0);
  expect(refused).toBeLessThan(4);
});

test("asks a local server for the window before the first request", async () => {
  using server = Bun.serve({
    port: 0,
    fetch: () =>
      Response.json({ default_generation_settings: { n_ctx: 12_000 } }),
  });
  const config: HarnessConfig = {
    ...testConfig(`http://localhost:${server.port}`),
    provider: "openai-compatible",
    model: "local",
  };
  expect(profileOf(config)).toMatchObject({
    contextTokens: 32_000,
    source: "default",
  });
  await learnProfile(config);
  expect(profileOf(config)).toMatchObject({
    contextTokens: 12_000,
    source: "provider",
    maxOutputTokens: 3_000,
    toolOutputChars: 4_800,
    toolCalls: "text",
  });
});

test("leaves room for the thoughts of a model that thinks by itself", () => {
  const output = (model: string, maxTokens?: number) =>
    profileOf({ ...testConfig("http://localhost:1"), model, maxTokens })
      .maxOutputTokens;
  expect(output("claude-haiku-4-5")).toBe(16_000);
  expect(output("claude-haiku-5-5")).toBe(32_000);
  expect(output("global.anthropic.claude-opus-5-6")).toBe(32_000);
  expect(output("claude-haiku-5-5", 9_000)).toBe(9_000);
});
