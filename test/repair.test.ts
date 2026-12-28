import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { newConversation } from "../src/agent/history";
import { runAgentTurn } from "../src/agent/turn";
import { parseLooseJson } from "../src/model/loose-json";
import { repairReply, resolveToolName } from "../src/model/repair";
import { WrittenCallFilter } from "../src/model/text-calls";
import { Toolbox, builtInTools } from "../src/tools";
import type { ModelResponse, ToolUseBlock } from "../src/types";
import { noUsage } from "../src/usage";
import {
  enterWorkspace,
  executeTool,
  startModel,
  stop,
  textBlock,
  toolBlock,
} from "./support";

const previousDirectory = process.cwd();
beforeEach(enterWorkspace);
afterEach(() => process.chdir(previousDirectory));

const { definitions } = new Toolbox(builtInTools);

type Call = [name: string, input: unknown];
/** A call as a small model wrote it, and what must come out of it. */
type BrokenCall = {
  what: string;
  sent: Call | string;
  runs?: Call;
  problem?: RegExp;
};

// Forms that models are known to produce, one line for each. The input is what
// arrives: JSON as text, or an object if the JSON itself is correct.
const BROKEN_CALLS: BrokenCall[] = [
  {
    what: "a comma at the end",
    sent: ["read_file", '{"path": "a.ts",}'],
    runs: ["read_file", { path: "a.ts" }],
  },
  {
    what: "no closing bracket",
    sent: ["read_file", '{"path": "a.ts"'],
    runs: ["read_file", { path: "a.ts" }],
  },
  {
    what: "one closing bracket too many",
    sent: ["read_file", '{"path": "a.ts"}}'],
    runs: ["read_file", { path: "a.ts" }],
  },
  {
    what: "a code block",
    sent: ["read_file", '```json\n{"path": "a.ts"}\n```'],
    runs: ["read_file", { path: "a.ts" }],
  },
  {
    what: "single quotes and Python's words",
    sent: ["search_files", "{'pattern': 'x', 'case_sensitive': True}"],
    runs: ["search_files", { pattern: "x", case_sensitive: true }],
  },
  {
    what: "keys without quotes",
    sent: ["read_file", '{path: "a.ts", offset: 5}'],
    runs: ["read_file", { path: "a.ts", offset: 5 }],
  },
  {
    what: "a line break inside a text",
    sent: ["write_file", '{"path": "a.ts", "content": "one\ntwo\n"}'],
    runs: ["write_file", { path: "a.ts", content: "one\ntwo\n" }],
  },
  {
    what: "a regex with single backslashes",
    sent: ["search_files", '{"pattern": "\\d+\\.ts"}'],
    runs: ["search_files", { pattern: "\\d+\\.ts" }],
  },
  {
    what: "the object as one text",
    sent: ["read_file", JSON.stringify(JSON.stringify({ path: "a.ts" }))],
    runs: ["read_file", { path: "a.ts" }],
  },
  {
    what: "the input in one more object",
    sent: ["read_file", { arguments: { path: "a.ts" } }],
    runs: ["read_file", { path: "a.ts" }],
  },
  {
    what: "a number as text",
    sent: ["read_file", { path: "a.ts", offset: "10", limit: "20" }],
    runs: ["read_file", { path: "a.ts", offset: 10, limit: 20 }],
  },
  {
    what: "a boolean as text",
    sent: ["search_files", { pattern: "x", case_sensitive: "False" }],
    runs: ["search_files", { pattern: "x", case_sensitive: false }],
  },
  {
    what: "a list as text",
    sent: [
      "update_tasks",
      { tasks: '[{"task": "look", "status": "pending"}]' },
    ],
    runs: ["update_tasks", { tasks: [{ task: "look", status: "pending" }] }],
  },
  {
    what: "one item where a list is wanted",
    sent: ["update_tasks", { tasks: { task: "look", status: "in-progress" } }],
    runs: [
      "update_tasks",
      { tasks: [{ task: "look", status: "in_progress" }] },
    ],
  },
  {
    what: "another spelling of the tool",
    sent: ["ReadFile", { path: "a.ts" }],
    runs: ["read_file", { path: "a.ts" }],
  },
  {
    what: "a namespace before the tool",
    sent: ["functions.read_file", { path: "a.ts" }],
    runs: ["read_file", { path: "a.ts" }],
  },
  {
    what: "a control token after the tool",
    sent: ["read_file<|channel|>commentary", { path: "a.ts" }],
    runs: ["read_file", { path: "a.ts" }],
  },
  {
    what: "names from another harness",
    sent: ["Edit", { file_path: "a.ts", old_string: "x", new_string: "y" }],
    runs: ["edit_file", { path: "a.ts", old_text: "x", new_text: "y" }],
  },
  {
    what: "another name for the shell",
    sent: ["bash", { cmd: "ls" }],
    runs: ["run_command", { command: "ls" }],
  },
  {
    what: "a call as text with Qwen's tags",
    sent: 'I will look.\n<tool_call>\n{"name": "read_file", "arguments": {"path": "a.ts"}}\n</tool_call>',
    runs: ["read_file", { path: "a.ts" }],
  },
  {
    what: "a call as text with parameters as tags",
    sent: "<tool_call>\n<function=read_file>\n<parameter=path>\na.ts\n</parameter>\n<parameter=offset>\n3\n</parameter>\n</function>\n</tool_call>",
    runs: ["read_file", { path: "a.ts", offset: 3 }],
  },
  {
    what: "a call as text in Mistral's form",
    sent: '[TOOL_CALLS][{"name": "read_file", "arguments": {"path": "a.ts"}}]',
    runs: ["read_file", { path: "a.ts" }],
  },
  {
    what: "a call as text in Llama's form",
    sent: '<|python_tag|>{"name": "read_file", "parameters": {"path": "a.ts"}}',
    runs: ["read_file", { path: "a.ts" }],
  },
  {
    what: "a call as nothing but JSON",
    sent: '{"name": "read_file", "arguments": {"path": "a.ts"}}',
    runs: ["read_file", { path: "a.ts" }],
  },
  {
    what: "a call in a code block after some text",
    sent: 'I read it first:\n```json\n{"name": "read_file", "arguments": {"path": "a.ts"}}\n```',
    runs: ["read_file", { path: "a.ts" }],
  },
  // From here on nobody can know what was meant, so the model has to be told.
  {
    what: "a file that was cut off",
    sent: ["write_file", '{"path": "a.ts", "content": "one\\ntw'],
    problem: /middle of a text.*several smaller calls/s,
  },
  {
    what: "a cut-off call as text",
    sent: '<tool_call>\n{"name": "write_file", "arguments": {"path": "a.ts", "content": "one',
    problem: /middle of a text/,
  },
  {
    what: "a number that may be cut off",
    sent: ["read_file", '{"path": "a.ts", "offset": 1'],
    problem: /stops before the end/,
  },
  {
    what: "quotes inside a text",
    sent: ["write_file", '{"path": "a.ts", "content": "say "hi" now"}'],
    problem: /not written as \\"/,
  },
  {
    what: "no input",
    sent: ["read_file", ""],
    problem: /Tool input 'path' .*Example/s,
  },
  {
    what: "a missing field",
    sent: ["read_file", {}],
    problem: /Tool input 'path' must be a non-empty string.*Example/s,
  },
  {
    what: "a field of the wrong type",
    sent: ["run_command", { command: 5 }],
    problem: /Tool input 'command' .*Example.*\{"command":"ls"\}/s,
  },
  {
    what: "a tool that does not exist",
    sent: ["deploy_app", { target: "x" }],
    problem: /Unknown tool: deploy_app\. Use one of these tools: .*read_file/s,
  },
];

const callOf = ([name, input]: Call): ToolUseBlock => ({
  type: "tool_use",
  id: "call_1",
  name,
  input,
});

const reply = (sent: Call | string): ModelResponse => ({
  content:
    typeof sent === "string" ? [{ type: "text", text: sent }] : [callOf(sent)],
  stop_reason: typeof sent === "string" ? "end_turn" : "tool_use",
  usage: noUsage(),
});

test.each(
  BROKEN_CALLS.filter(({ runs }) => runs).map((c) => [c.what, c] as const),
)("repairs %s", (_, { sent, runs }) => {
  const { response, repairs } = repairReply(reply(sent), definitions, true);
  const calls = response.content.filter(({ type }) => type === "tool_use");
  expect(calls).toMatchObject([{ name: runs![0], input: runs![1] }]);
  expect(calls[0]).not.toHaveProperty("problem");
  expect(response.stop_reason).toBe("tool_use");
  expect(repairs).toHaveLength(1);
});

test.each(
  BROKEN_CALLS.filter(({ problem }) => problem).map(
    (c) => [c.what, c] as const,
  ),
)("explains %s to the model and runs nothing", async (_, { sent, problem }) => {
  const asked: unknown[] = [];
  const block =
    typeof sent === "string"
      ? textBlock(sent)
      : toolBlock(
          sent[0],
          sent[1],
          0,
          typeof sent[1] === "string" ? sent[1] : undefined,
        );
  using model = startModel([
    [block + stop(typeof sent === "string" ? "end_turn" : "tool_use")],
    [textBlock("done") + stop("end_turn")],
  ]);
  const turn = await runAgentTurn(
    { ...model.config(), toolCalls: "text" },
    newConversation(),
    "go",
    {
      approveTool: async (call) => {
        asked.push(call);
        return true;
      },
    },
  );
  expect(turn.text).toBe("done");
  expect(asked).toEqual([]);
  const [result] = model.requests[1].messages.at(-1)!.content;
  expect(result.is_error).toBe(true);
  expect(result.content).toMatch(problem!);
  expect(await Bun.file("a.ts").exists()).toBe(false);
});

test("leaves correct calls and plain answers alone", () => {
  const input = { path: "a.ts", offset: 2 };
  const native = reply(["read_file", input]);
  const repaired = repairReply(native, definitions, true);
  expect(repaired.repairs).toEqual([]);
  expect(repaired.response.content[0]).toEqual(callOf(["read_file", input]));

  for (const text of [
    "Use `read_file` to look at it.",
    '{"name": "Ada", "arguments": {"age": 36}}',
    'The config is:\n```json\n{"name": "app", "version": 2}\n```',
  ]) {
    const answer = reply(text);
    expect(repairReply(answer, definitions, true).response).toBe(answer);
  }
});

test("reads calls in the text only of models that need it", () => {
  const written = reply(
    '<tool_call>{"name": "read_file", "arguments": {"path": "a.ts"}}</tool_call>',
  );
  expect(repairReply(written, definitions, false).response).toBe(written);
});

test("never changes a value where something would get lost", () => {
  const cases: Call[] = [
    ["read_file", { path: "a.ts", offset: "5 lines" }],
    ["read_file", { path: "a.ts", offset: "007" }],
    ["run_command", { command: 5 }],
    ["run_command", { command: "ls", cmd: "rm -rf ." }],
  ];
  for (const call of cases) {
    const { response } = repairReply(reply(call), definitions, true);
    expect(response.content[0]).toMatchObject({ input: call[1] });
  }
});

test("a wrong name only counts if it can mean one tool", () => {
  const names = ["read_file", "docs_read", "docs__search"];
  expect(resolveToolName("ReadFile", names)).toBe("read_file");
  expect(resolveToolName("docs-search", names)).toBe("docs__search");
  expect(resolveToolName("x", names)).toBeUndefined();
  expect(resolveToolName("read_it", ["read-it", "readIt"])).toBeUndefined();
});

test("does not read a JSON text as if it were an object with a prototype", () => {
  const parsed = parseLooseJson('{"__proto__": {"x": 1},}');
  expect("value" in parsed && Object.keys(parsed.value as object)).toEqual([
    "__proto__",
  ]);
  expect(({} as Record<string, unknown>).x).toBeUndefined();
});

test("the user is asked about the repaired call, and it runs as shown", async () => {
  using model = startModel([
    [
      toolBlock("Write", null, 0, "{'file_path': 'a.txt', 'content': 'hi',}") +
        stop("tool_use"),
    ],
    [textBlock("done") + stop("end_turn")],
  ]);
  const asked: ToolUseBlock[] = [];
  await runAgentTurn(model.config(), newConversation(), "go", {
    approveTool: async (call) => {
      asked.push(call);
      return true;
    },
  });
  expect(asked).toMatchObject([
    { name: "write_file", input: { path: "a.txt", content: "hi" } },
  ]);
  expect(await readFile("a.txt", "utf8")).toBe("hi");
  // The model sees its call as it ran, which it can copy.
  const [, sent] = model.requests[1].messages;
  expect(sent.content[0]).toMatchObject({ name: "write_file" });
  expect(await readFile("test.log", "utf8")).toContain('"name,syntax,fields"');
});

test("a call written as text runs, and the user does not see its JSON", async () => {
  await Bun.write("a.txt", "the content");
  const call =
    'Let me look. <tool_call>{"name": "read_file", "arguments": {"path": "a.txt"}}</tool_call>';
  using model = startModel([
    [textBlock(call) + stop("end_turn")],
    [textBlock("It says: the content") + stop("end_turn")],
  ]);
  let shown = "";
  const turn = await runAgentTurn(
    { ...model.config(), toolCalls: "text" },
    newConversation(),
    "What does a.txt say?",
    { onText: (text) => (shown += text) },
  );
  expect(turn.text).toBe("It says: the content");
  expect(shown).toBe("Let me look. It says: the content");
  const result = model.requests[1].messages.at(-1)!.content[0];
  expect(result.content).toContain("the content");
});

test("shows all text that is not a call, in whatever pieces it arrives", () => {
  const texts = [
    "a < b and [x] and <tool, done",
    '```json\n{"a": 1}\n```\nThat is it.',
    "```ts\nconst a = [1];\n```",
    "  \n[1] is a list",
    "[TOOL_CALL is not a marker]",
  ];
  for (const text of texts)
    for (const size of [1, 3, 100]) {
      let shown = "";
      const filter = new WrittenCallFilter((part) => (shown += part));
      for (let index = 0; index < text.length; index += size)
        filter.add(text.slice(index, index + size));
      filter.end(false);
      expect(shown).toBe(text);
    }
});

test("an empty text for an unused option is ignored", async () => {
  await Bun.write("a.txt", "needle");
  const found = await executeTool(
    "search_files",
    { pattern: "needle", path: "" },
    5_000,
  );
  expect(found).toContain("a.txt");
});
