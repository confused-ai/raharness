import { expect, test } from "bun:test";
import { CLEARED_TOOL_RESULT } from "../src/agent/compaction";
import { selectContext } from "../src/agent/history";
import type { Message } from "../src/types";

const thinking = {
  type: "thinking" as const,
  thinking: "",
  providerMetadata: { anthropic: { signature: "S" } },
};
const step = (id: string, output: string): Message[] => [
  {
    role: "assistant",
    content: [thinking, { type: "tool_use", id, name: "read_file", input: {} }],
  },
  {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: id, content: output }],
  },
];
const answer: Message = {
  role: "assistant",
  content: [thinking, { type: "text", text: "ok" }],
};
const limits = (maxHistoryChars: number, maxHistoryMessages = 80) => ({
  maxHistoryChars,
  maxHistoryMessages,
});

test("sends the history unchanged when it fits", () => {
  const messages: Message[] = [
    { role: "user", content: "one" },
    ...step("a", "x"),
    answer,
  ];
  expect(selectContext(messages, limits(10_000)).messages).toEqual(messages);
});

test("drops whole old turns and the thinking that depended on them", () => {
  const messages: Message[] = [
    { role: "user", content: "one" },
    ...step("a", "x".repeat(5_000)),
    answer,
    { role: "user", content: "two" },
    answer,
    { role: "user", content: "three" },
  ];
  const before = structuredClone(messages);
  const context = selectContext(messages, limits(2_000));
  expect(context.droppedTurns).toBe(1);
  expect(context.messages).toEqual([
    { role: "user", content: "two" },
    { role: "assistant", content: [{ type: "text", text: "ok" }] },
    { role: "user", content: "three" },
  ]);
  expect(messages).toEqual(before);
});

test("clears old output in an oversized turn, keeping thinking before the edit", () => {
  const messages: Message[] = [
    { role: "user", content: "one" },
    ...step("a", "x".repeat(5_000)),
    ...step("b", "y".repeat(5_000)),
  ];
  const context = selectContext(messages, limits(7_000));
  const content = context.messages.map((message) => message.content as any[]);
  expect(context.clearedToolResults).toBe(1);
  expect(content[1][0]).toEqual(thinking);
  expect(content[2][0].content).toBe(CLEARED_TOOL_RESULT);
  expect(content[3].map((block) => block.type)).toEqual(["tool_use"]);
  // The newest result stays complete, and says what the turn is about.
  expect(content[4][0].content).toStartWith("y".repeat(5_000));
  expect(content[4][0].content).toContain("The user's request: one");
});

test("keeps the newest turn even when it alone exceeds both limits", () => {
  const messages: Message[] = [
    { role: "user", content: "one" },
    ...step("a", "x".repeat(5_000)),
  ];
  expect(selectContext(messages, limits(100, 1)).messages).toHaveLength(3);
});

test("clears in batches, so consecutive requests mostly start the same", () => {
  const messages: Message[] = [{ role: "user", content: "go" }];
  let previous: Message[] = [];
  let changes = 0;
  for (let index = 0; index < 40; index++) {
    messages.push(...step(`t${index}`, "x".repeat(1_000)));
    const sent = selectContext(messages, limits(20_000, 400)).messages;
    expect(JSON.stringify(sent).length).toBeLessThan(21_000);
    if (!Bun.deepEquals(sent.slice(0, previous.length), previous)) changes++;
    previous = sent;
  }
  expect(changes).toBeGreaterThan(0);
  expect(changes).toBeLessThan(6);
});

test("keeps the thinking produced after the last clearing", () => {
  const messages: Message[] = [
    { role: "user", content: "one" },
    ...step("a", "x".repeat(5_000)),
    ...step("b", "y".repeat(5_000)),
    ...step("c", "z"),
  ];
  const { messages: sent } = selectContext(messages, limits(7_000));
  const types = [1, 3, 5].map((index) =>
    (sent[index].content as any[]).map((block) => block.type),
  );
  expect(types).toEqual([
    ["thinking", "tool_use"],
    ["tool_use"],
    ["thinking", "tool_use"],
  ]);
});
