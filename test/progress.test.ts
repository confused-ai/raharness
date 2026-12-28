import { beforeEach, expect, test } from "bun:test";
import { CLEARED_TOOL_RESULT } from "../src/agent/compaction";
import { newConversation } from "../src/agent/history";
import { Progress } from "../src/agent/progress";
import { runAgentTurn, type TurnOptions } from "../src/agent/turn";
import { Toolbox, builtInTools } from "../src/tools";
import type { ToolUseBlock } from "../src/types";
import {
  enterWorkspace,
  startModel,
  stop,
  textBlock,
  toolBlock,
} from "./support";

type Input = Record<string, unknown>;
type Call = [name: string, input: Input, output?: string, isError?: boolean];

const read = (path: string, output = "text"): Call => [
  "read_file",
  { path },
  output,
];
const run = (command: string, output = "exit code: 0"): Call => [
  "run_command",
  { command },
  output,
];
const write = (content: string): Call => [
  "write_file",
  { path: "a.txt", content },
  "File written.",
];

let ids = 0;
const toBlock = ([name, input]: Call): ToolUseBlock => ({
  type: "tool_use",
  id: `call-${ids++}`,
  name,
  input,
});

/** Goes through steps as a turn does. Every step says what happened in it. */
function play(steps: Call[][], progress = newProgress()) {
  return steps.map((step) => {
    const calls = step.map(toBlock);
    const refusals = progress.refusals(calls);
    const { results, stop } = progress.add(
      calls,
      calls.map(({ id }, index) => {
        const refusal = refusals.get(id);
        const [, , output = "ok", isError = false] = step[index];
        return {
          type: "tool_result",
          tool_use_id: id,
          content: refusal ?? output,
          ...((refusal || isError) && { is_error: true }),
        };
      }),
    );
    return {
      refused: refusals.size,
      note: /<harness-note>\n(.*)\n<\/harness-note>$/s.exec(
        results.at(-1)!.content,
      )?.[1],
      stop,
    };
  });
}
const newProgress = () => new Progress(new Toolbox(builtInTools));
const repeat = (count: number, ...steps: Call[][]): Call[][] =>
  Array.from({ length: count }, () => steps).flat();

beforeEach(async () => void (await enterWorkspace()));

test("a command described in other words is still the same command", () => {
  const described = (description: string): Call[] => [
    ["run_command", { command: "bun test", description }, "exit code: 0"],
  ];
  const steps = play([
    described("Run the tests"),
    described("Run all tests"),
    described("Check that the tests pass"),
    described("Run the test suite"),
  ]);
  expect(steps.map(({ refused }) => refused)).toEqual([0, 0, 0, 1]);
});

test("an identical call is noted, refused, and then ends the turn", () => {
  const steps = play(repeat(4, [read("a.txt")]));
  expect(steps.map(({ refused }) => refused)).toEqual([0, 0, 1, 1]);
  expect(steps[0].note).toBeUndefined();
  expect(steps[1].note).toContain("same call of read_file");
  expect(steps.map(({ stop }) => stop)).toEqual([
    undefined,
    undefined,
    undefined,
    "no_progress",
  ]);
});

test("the order of the input fields does not matter", () => {
  const steps = play([
    [["read_file", { path: "a", offset: 1 }]],
    [["read_file", { offset: 1, path: "a" }]],
  ]);
  expect(steps[1].note).toBeDefined();
});

test("a call may run again after a change, or with another result", () => {
  const changed = play([
    [read("a.txt", "one")],
    [write("two")],
    [read("a.txt", "one")],
    [write("three")],
    [read("a.txt", "one")],
  ]);
  const growing = play(
    Array.from({ length: 6 }, (_, index) => [read("log", `line ${index}`)]),
  );
  for (const { refused, note, stop } of [...changed, ...growing])
    expect({ refused, note, stop }).toEqual({
      refused: 0,
      note: undefined,
      stop: undefined,
    });
});

test("a command may run three times, and its duration does not count", () => {
  const steps = play(
    [1, 2, 3, 4].map((time) => [run("bun test", `exit code: 1\n[${time}ms]`)]),
  );
  expect(steps.map(({ refused }) => refused)).toEqual([0, 0, 0, 1]);
});

test("a loop over several steps is refused although it changes files", () => {
  const steps = play(
    repeat(4, [write("x")], [run("bun test", "exit code: 1\nfails")]),
  );
  const firstRefused = steps.findIndex(({ refused }) => refused > 0);
  expect(firstRefused).toBeLessThanOrEqual(6);
  expect(steps[7].stop).toBe("no_progress");
});

test("changes in the same step count, in the order of the calls", () => {
  const fails = run("bun test", "exit code: 1\nfailed");
  const edit = (text: number) => write(`version ${text}`);
  const progress = newProgress();
  // The test runs after each edit ...
  const after = play(
    [1, 2, 3, 4, 5].map((text) => [edit(text), fails]),
    progress,
  );
  expect(after.map(({ refused }) => refused)).toEqual([0, 0, 0, 0, 0]);
  expect(after[1].note).toBeUndefined();
  expect(after[2].note).toContain("failed 3 times");
  // ... or before the next one.
  const before = play([6, 7, 8, 9].map((text) => [fails, edit(text)]));
  expect(before.map(({ refused }) => refused)).toEqual([0, 0, 0, 0]);
  expect(before[2].note).toContain("failed 3 times");
  // Without an edit it does not run a fourth time, but it does after one.
  const alone = newProgress();
  play(repeat(3, [fails]), alone);
  expect(play([[edit(1), fails]], alone)[0].refused).toBe(0);
});

test("a call that did not run does not count as a run", () => {
  const skipped: Call = [
    "run_command",
    { command: "bun test" },
    "Not run: an earlier call in the same step failed.",
    true,
  ];
  const edit = (text: number): Call => [
    "edit_file",
    { path: "a.txt", old_text: `${text}`, new_text: "x" },
    "old_text was not found.",
    true,
  ];
  const progress = newProgress();
  for (const { refused, note } of play(
    [1, 2, 3].map((text) => [edit(text), skipped]),
    progress,
  ))
    expect({ refused, note }).toEqual({ refused: 0, note: undefined });
  expect(play([[run("bun test")]], progress)[0]).toMatchObject({
    refused: 0,
    note: undefined,
  });
  // Too many calls in one step.
  const tooMany: Call = ["read_file", { path: "b" }, "Not run: only 1", true];
  const other = newProgress();
  play(
    [
      [read("a"), tooMany],
      [read("c"), tooMany],
    ],
    other,
  );
  expect(play([[read("b")]], other)[0].refused).toBe(0);
});

test("the same failure after three different changes gets a note", () => {
  const steps = play(
    ["a", "b", "c"].flatMap((content) => [
      [write(content)],
      [run("bun test", "exit code: 1\nfails")],
    ]),
  );
  expect(steps[3].note).toBeUndefined();
  expect(steps[5].note).toContain("failed 3 times with the same output");
  expect(steps[5].refused).toBe(0);
});

test("three steps with only invalid calls end the turn", () => {
  const invalid: Call = [
    "read_file",
    {},
    'Tool input "path" must be a string',
    true,
  ];
  const stops = play([
    [invalid],
    [invalid],
    [read("a")],
    ...repeat(3, [invalid]),
  ]);
  expect(stops.map(({ stop }) => stop)).toEqual([
    ...Array(5).fill(undefined),
    "invalid_calls",
  ]);
});

test("steps that bring nothing new get a note, and then end the turn", () => {
  // Never the same order, so that it is not a loop of steps.
  const paths = "abcabdacdbcdabdcabcdacbd".split("");
  const steps = play(
    paths.map((path, index) => [
      read(path),
      // Something changes each time, so that the calls may run.
      run(index % 2 ? "touch x" : "touch y"),
    ]),
  );
  expect(steps.some(({ note }) => note?.includes("nothing new"))).toBe(true);
  expect(steps.some(({ stop }) => stop === "no_progress")).toBe(true);
});

test("a call may run again once its result is not shown any more", () => {
  const progress = newProgress();
  play(repeat(2, [read("a")]), progress);
  progress.showsWithout(1);
  expect(play([[read("a")]], progress)[0].refused).toBe(0);
});

const reads = [toolBlock("read_file", { path: "a.txt" }) + stop("tool_use")];
const turnWith = (
  model: ReturnType<typeof startModel>,
  options?: TurnOptions,
  config?: Parameters<typeof model.config>[0],
) => runAgentTurn(model.config(config), newConversation(), "go", options);

test("a turn that repeats itself ends with the model's own report", async () => {
  await Bun.write("a.txt", "text");
  using model = startModel([
    ...Array(4).fill(reads),
    [textBlock("I could not go on.") + stop("end_turn")],
  ]);
  const turn = await turnWith(model);
  expect(turn).toMatchObject({
    stopReason: "no_progress",
    text: "I could not go on.",
  });
  expect(model.requests).toHaveLength(5);
  expect(turn.conversation.messages.at(-1)).toEqual({
    role: "assistant",
    content: [{ type: "text", text: "I could not go on." }],
  });
});

test("a message in between lets the agent repeat a call", async () => {
  await Bun.write("a.txt", "text");
  using model = startModel([
    ...Array(4).fill(reads),
    [textBlock("Read it again.") + stop("end_turn")],
  ]);
  let asked = 0;
  const turn = await turnWith(model, {
    nextMessage: () =>
      ++asked === 2 ? { role: "user", content: "Read it again" } : undefined,
  });
  expect(turn).toMatchObject({
    stopReason: "end_turn",
    text: "Read it again.",
  });
  const results = turn.conversation.messages
    .flatMap(({ content }) => content as any[])
    .filter((block) => block.type === "tool_result");
  expect(results).toHaveLength(4);
  for (const { is_error } of results) expect(is_error).toBeUndefined();
});

test("a turn that ends early leaves a new message for the next turn", async () => {
  await Bun.write("a.txt", "text");
  using model = startModel([
    ...Array(4).fill(reads),
    [textBlock("I could not go on.") + stop("end_turn")],
  ]);
  let asked = 0;
  const turn = await turnWith(model, {
    // Written during the last step.
    nextMessage: () => {
      asked++;
      return model.requests.length === 4
        ? { role: "user", content: "Do it like this" }
        : undefined;
    },
  });
  expect(turn.stopReason).toBe("no_progress");
  expect(asked).toBe(3);
  expect(JSON.stringify(turn.conversation)).not.toContain("Do it like this");
});

test("the harness reports itself if the model does not", async () => {
  using model = startModel([
    [
      toolBlock("write_file", { path: "made.txt", content: "x" }) +
        stop("tool_use"),
    ],
    // It calls a tool again instead of reporting. That call must not run.
    [
      toolBlock("write_file", { path: "late.txt", content: "x" }) +
        stop("tool_use"),
    ],
  ]);
  let shown = "";
  const turn = await turnWith(
    model,
    { approveTool: async () => true, onText: (text) => (shown += text) },
    { maxAgentSteps: 1 },
  );
  expect(turn.stopReason).toBe("max_steps");
  expect(turn.text).toContain("all steps allowed for one message are used");
  expect(turn.text).toContain("Files changed in this turn: made.txt");
  expect(shown).toContain(turn.text);
  expect(await Bun.file("late.txt").exists()).toBe(false);
});

test("near the token limit, one last request is for the report", async () => {
  const replies = (tokens: number) => [
    [toolBlock("calculate", { expression: "1+1" }) + stop("tool_use", tokens)],
    [textBlock("It is 2.") + stop("end_turn", 1)],
  ];
  using near = startModel(replies(95));
  expect(await turnWith(near, {}, { maxTurnTokens: 100 })).toMatchObject({
    stopReason: "max_turn_tokens",
    text: "It is 2.",
  });
  // Nothing is left for a report by the model.
  using over = startModel(replies(100));
  const turn = await turnWith(over, {}, { maxTurnTokens: 100 });
  expect(turn.stopReason).toBe("max_turn_tokens");
  expect(over.requests).toHaveLength(1);
});

test("stopping during the report still stops the turn", async () => {
  const stopping = new AbortController();
  using model = startModel([
    [toolBlock("calculate", { expression: "1+1" }) + stop("tool_use")],
    [textBlock("never complete")],
  ]);
  const turn = turnWith(
    model,
    { signal: stopping.signal, onText: () => stopping.abort() },
    { maxAgentSteps: 1 },
  );
  await expect(turn).rejects.toThrow();
});

test("does not write a mark for removed text into a file", async () => {
  using model = startModel([
    [
      toolBlock("write_file", { path: "a.txt", content: CLEARED_TOOL_RESULT }) +
        stop("tool_use"),
    ],
    [textBlock("done") + stop("end_turn")],
  ]);
  await turnWith(model, { approveTool: async () => true });
  expect(await Bun.file("a.txt").exists()).toBe(false);
  expect(JSON.stringify(model.requests[1])).toContain(
    "is only a mark for text",
  );
});
