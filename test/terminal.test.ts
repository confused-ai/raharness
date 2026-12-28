import { expect, spyOn, test } from "bun:test";
import type { Key } from "ink";
import { DECLINED } from "../src/agent/tool-calls";
import { listCommands } from "../src/cli/commands";
import { menuItems, matchingFiles } from "../src/cli/terminal/completion";
import { formatChange, plannedChange } from "../src/cli/terminal/diff";
import { draftOf, moveRow, remove } from "../src/cli/terminal/editor";
import { renderMarkdown, splitFinished } from "../src/cli/terminal/markdown";
import type { Word } from "../src/cli/terminal/finale";
import {
  Mascot,
  moodFor,
  trickIn,
  wordAfter,
} from "../src/cli/terminal/mascot";
import { MORPH_SECONDS, PROP_COLUMNS } from "../src/cli/terminal/props";
import { shapesOf, Tail } from "../src/cli/terminal/shapes";
import {
  drawOctopus,
  LARGE,
  LASTS,
  octopusFace,
  PASSAGE_SECONDS,
  SMALL,
  STAGE,
  TRICKS,
  type Mood,
  type Octopus,
} from "../src/cli/terminal/octopus";
import { Prompt } from "../src/cli/terminal/prompt";
import { Question } from "../src/cli/terminal/question";
import { Display, lastLines } from "../src/cli/terminal/display";
import {
  renderScreen,
  stepLine,
  type ScreenState,
} from "../src/cli/terminal/screen";
import {
  callDetails,
  callDoing,
  callTitle,
  outcomeOf,
  resultText,
} from "../src/cli/terminal/tool-text";
import { Signals } from "../src/cli/terminal/signals";
import {
  badge,
  color,
  hasRoundBadges,
  plainText,
  shine,
} from "../src/cli/terminal/style";
import { theme, backgroundIn, tintsFor } from "../src/cli/terminal/theme";
import { approvalScope } from "../src/cli/approval";
import { Permissions } from "../src/cli/permissions";
import { tasksIn, updateTasks } from "../src/tools/update-tasks";
import { enterWorkspace } from "./support";

const key = (pressed: Partial<Key> = {}): Key => pressed as Key;
const enter = key({ return: true });
const plain = plainText;

const commands = listCommands({
  agents: () => [
    { value: "general", description: "anything" },
    { value: "coding", description: "code" },
  ],
  sessions: () => [{ value: "1", description: "an old one" }],
  modes: () => new Permissions().choices(),
  models: () => [],
  loadModels: async () => {},
  settings: () => [],
  messages: () => [],
  skills: () => [],
  schedules: () => [],
  valuesOf: () => [{ value: "high", description: "" }],
});

function startPrompt(files: string[] = []) {
  const prompt = new Prompt(
    async () => files,
    () => undefined,
  );
  prompt.commands = commands;
  return {
    prompt,
    type: (text: string) => prompt.key(text, key(), 40),
    press: (pressed: Partial<Key>, letter = "") =>
      prompt.key(letter, key(pressed), 40),
  };
}

test("Markdown fits the width, with lists, tasks, tables and code", () => {
  const source =
    "# Title\n\nSome **bold** text that is long enough to wrap.\n\n- [x] done\n- one\n  1. two\n\n| a | b |\n|---|---|\n| 1 | a longer cell with words |\n\n```ts\nconst x = 1;\n```";
  const lines = plain(renderMarkdown(source, 30)).split("\n");
  for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThan(31);
  const text = lines.join("\n");
  expect(text).toContain("Title\n\nSome bold text");
  expect(text).toContain("\n☒ done\n• one\n  1. two\n");
  expect(text).toContain("│ 1 │ a longer cell");
  expect(text).toContain("\n  const x = 1;");
});

test("a link always shows where it leads", () => {
  expect(plain(renderMarkdown("[safe.com](https://evil.com)", 60))).toBe(
    "safe.com (https://evil.com)",
  );
});

test("only finished blocks of a reply are final", () => {
  const source = "One.\n\n```js\na\n\nb";
  const { finished, open } = splitFinished(source);
  expect(finished).toBe("One.\n\n");
  expect(open).toBe("```js\na\n\nb");
  expect(splitFinished("Just started")).toEqual({
    finished: "",
    open: "Just started",
  });
});

test("editing treats what looks like one character as one", () => {
  expect(remove(draftOf("a👩‍👩‍👧"), "left").text).toBe("a");
  expect(remove(draftOf("fix [Pasted text #1, 3 lines]"), "left").text).toBe(
    "fix ",
  );
  expect(remove(draftOf("two words"), "wordLeft").text).toBe("two ");
  // Up and down follow the rows on the screen, not only the line breaks.
  const up = moveRow(draftOf("abcdef"), -1, 4)!;
  expect(up.cursor).toBe(2);
  expect(moveRow(up, -1, 4)).toBeUndefined();
});

test("the menu completes commands, their arguments and files", async () => {
  const { prompt, type, press } = startPrompt(["src/a.ts", "README.md"]);
  type("/age");
  expect(prompt.menu.map(({ label }) => label)).toEqual([
    "/agent name",
    "/agents",
  ]);
  // The first one needs an argument, so Enter does not send it yet.
  expect(press({ return: true })).toBeUndefined();
  expect(prompt.draft.text).toBe("/agent ");
  press({ downArrow: true });
  expect(press({ return: true })!.text).toBe("/agent coding");

  type("see @read");
  await Bun.sleep(0);
  expect(press({ return: true })).toBeUndefined();
  expect(prompt.draft.text).toBe("see @README.md ");
});

test("a command is sent at once if nothing has to follow", () => {
  const { prompt, type, press } = startPrompt();
  type("/mcp");
  expect(press({ return: true })!.text).toBe("/mcp");
  // Only half typed, so there is time to add something.
  type("/mc");
  expect(press({ return: true })).toBeUndefined();
  expect(prompt.draft.text).toBe("/mcp ");
});

test("choosing a conversation to delete does not delete it yet", () => {
  const [item] = menuItems(draftOf("/delete "), commands, []);
  expect(item.sends).toBe(false);
  const [resume] = menuItems(draftOf("/resume "), commands, []);
  expect(resume.sends).toBe(true);
});

test("a match in a file's name comes before one in its folder", () => {
  expect(
    matchingFiles(["test/x.ts", "src/latest.ts", "src/test.ts"], "test"),
  ).toEqual(["src/test.ts", "src/latest.ts", "test/x.ts"]);
});

test("new lines, history and several keys at once", () => {
  const { prompt, type, press } = startPrompt();
  expect(type("first\r")!.text).toBe("first");
  type("a\\");
  press({ return: true });
  type("b");
  press({ return: true, shift: true });
  type("c");
  expect(press({ return: true })!.text).toBe("a\nb\nc");

  type("draft");
  press({ upArrow: true });
  expect(prompt.draft.text).toBe("a\nb\nc");
  for (let row = 0; row < 3; row++) press({ upArrow: true });
  expect(prompt.draft.text).toBe("first");
  press({ downArrow: true });
  for (let row = 0; row < 3; row++) press({ downArrow: true });
  expect(prompt.draft.text).toBe("draft");
  type("\u0015new");
  expect(prompt.draft.text).toBe("new");
});

test("a paste never sends anything and is filled in when sent", () => {
  const { prompt, type, press } = startPrompt();
  prompt.paste("one\r\ntwo\r");
  expect(prompt.draft.text).toBe("[Pasted text #1, 2 lines]");
  type(" ok");
  expect(press({ return: true })).toEqual({
    shown: "[Pasted text #1, 2 lines] ok",
    text: "one\ntwo ok",
    attachments: [],
  });
});

const ask = (preselect = true) =>
  new Question({
    title: "Run?",
    choices: ["Yes", "Yes, always", "No"],
    preselect,
    now: 0,
  });

test("a question is answered with Enter, a number, or what to do instead", () => {
  expect(ask().key("", enter, 1_000)).toEqual({
    choice: 0,
    text: "",
  });
  expect(ask().key("2", key(), 1_000)).toEqual({
    choice: 1,
    text: "",
  });
  const no = ask();
  expect(no.key("3", key(), 1_000)).toBeUndefined();
  no.key("use 1 file", key(), 1_010);
  expect(no.key("", enter, 1_020)).toEqual({
    choice: 2,
    text: "use 1 file",
  });
});

test("typing meant for the input box never approves anything", () => {
  // The question appears while the user types, so Enter comes right after.
  const early = ask();
  for (const [index, letter] of [..."fix 1 2"].entries())
    expect(early.key(letter, key(), index * 100)).toBeUndefined();
  expect(early.key("", enter, 5_000)).toBeUndefined();

  const slow = ask();
  expect(slow.key("f", key(), 1_000)).toBeUndefined();
  expect(slow.key("1", key(), 1_100)).toBeUndefined();
  expect(slow.key("", enter, 5_000)).toBeUndefined();

  // Some text was already there: nothing is selected.
  expect(ask(false).key("", enter, 5_000)).toBeUndefined();
  const pasted = ask();
  pasted.paste("1\r");
  expect(pasted.feedback.text).toBe("");
});

test("'don't ask again' covers no more than it says", () => {
  const scope = (name: string, input: unknown) =>
    approvalScope({ type: "tool_use", id: "1", name, input })?.key;
  expect(scope("write_file", { path: "a" })).toBe(
    scope("edit_file", { path: "b" })!,
  );
  expect(scope("run_command", { command: "ls" })).not.toBe(
    scope("run_command", { command: "ls; rm x" })!,
  );
  expect(scope("fetch_url", { url: "https://a.com/1" })).not.toBe(
    scope("fetch_url", { url: "https://a.com.evil.com/1" })!,
  );
  expect(scope("read_file", { path: ".env" })).toBeUndefined();
  expect(scope("remember", { fact: "x" })).toBeUndefined();
  expect(scope("forget", { fact: "x" })).toBeUndefined();
});

test("a change is shown completely, with hidden characters visible", async () => {
  await enterWorkspace();
  await Bun.write("a.ts", "one\ntwo\nthree\n");
  const edit = { path: "a.ts", old_text: "two", new_text: "2\u202e\u001b[2K" };
  const change = await plannedChange("edit_file", edit);
  const shown = plain(formatChange(change, 60));
  expect(shown).toBe(
    "+1 -1\n1   one\n2 - two\n2 + 2\\u202e\\u001b[2K\n3   three",
  );
  const created = await plannedChange("write_file", {
    path: "new.ts",
    content: "x\ny",
  });
  expect(plain(formatChange(created, 60))).toBe("2 lines\n1 + x\n2 + y");
});

test("a command is repeated in full unless its title shows all of it", async () => {
  const details = (command: string, title: string) =>
    callDetails({ name: "run_command", input: { command } }, title, 80);
  expect(await details("ls", "● Run    ls")).toBe("");
  expect(await details("ls\nrm x", "Run    ls rm x")).toBe("$ ls\nrm x");
  const long = `${"a".repeat(150)}; rm x`;
  const shown = await details(
    long,
    `Run    ${"a".repeat(70)}…  by the x agent`,
  );
  expect(shown.replaceAll("\n", "")).toBe(`$ ${long}`);
});

test("what the agent says about a command never replaces the command", async () => {
  const call = (description: unknown, command = "rm x") => ({
    name: "run_command",
    input: { command, description },
  });
  const described = call("Tidy up\u001b[2K");
  expect(plain(callTitle(described, 80))).toMatch(
    /^ ?Run +Tidy up \[2K {2}rm x$/,
  );
  expect(callDoing(described)).toBe("Tidy up [2K");
  // Before the user approves it, it is always shown on its own.
  for (const text of ["Tidy up", "rm x", "List files  rm x  "]) {
    const title = `● ${callTitle(call(text), 80, false)}`;
    expect(await callDetails(call(text), title, 80)).toBe("$ rm x");
  }
  // Without a usable description, the command is the title.
  for (const text of [undefined, "", "  ", 5])
    expect(plain(callTitle(call(text), 80))).toMatch(/^ ?Run +rm x$/);
});

test("badges are round only where that is sure to be drawn", () => {
  expect(hasRoundBadges({ TERM_PROGRAM: "vscode" })).toBe(true);
  expect(hasRoundBadges({ TERM: "xterm-kitty" })).toBe(true);
  expect(hasRoundBadges({ TERM_PROGRAM: "Apple_Terminal" })).toBe(false);
  expect(hasRoundBadges({ TERM_PROGRAM: "vscode", BADGES: "square" })).toBe(
    false,
  );
  expect(hasRoundBadges({ BADGES: "round" })).toBe(true);

  const level = color.level;
  try {
    color.level = 3;
    const [round, square] = [true, false].map((isRound) =>
      badge("Read", "look", isRound),
    );
    expect(Bun.stripANSI(round)).toBe("\ue0b6Read\ue0b4");
    expect(Bun.stripANSI(square)).toBe(" Read ");
    expect(Bun.stringWidth(round)).toBe(Bun.stringWidth(square));
    // Copied or read aloud, only the word is left.
    expect(plainText(round)).toBe("Read");
    color.level = 0;
    expect(Bun.stripANSI(badge("Read", "look", true))).toBe("Read");
  } finally {
    color.level = level;
  }
});

test("a call says what it does, on what, and whether it worked", () => {
  const read = { name: "read_file", input: { path: "src/app.ts" } };
  const run = { name: "run_command", input: { command: "bun test" } };
  const other = { name: "crm__find", input: { id: 7 } };
  expect(plain(callTitle(read, 80))).toBe("Read   app.ts  src");
  expect(plain(callTitle(run, 80))).toBe("Run    bun test");
  expect(plain(callTitle(other, 80))).toBe('crm__find {"id":7}');
  expect(callDoing(read)).toBe("Reading src/app.ts");
  expect(callDoing(run)).toBe("Running bun test");
  expect(callDoing(other)).toBe("Using crm__find");
  // Hidden characters cannot make it look like something else.
  const hidden = { name: "run_command", input: { command: "a\u001b[2Kb" } };
  expect(callDoing(hidden)).not.toContain("\u001b");

  const result = (content: string, is_error?: boolean) => ({
    type: "tool_result" as const,
    tool_use_id: "1",
    content,
    is_error,
  });
  expect(outcomeOf(run, result("exit code: 0\nstdout:\n"))).toBe("ok");
  expect(outcomeOf(run, result("exit code: 1\nstdout:\n"))).toBe("failed");
  expect(outcomeOf(read, result("no such file", true))).toBe("failed");
  expect(outcomeOf(read, result(DECLINED, true))).toBe("declined");
});

test("long output is shortened, and kept for Ctrl-O", () => {
  const output = Array.from({ length: 20 }, (_, index) => `line ${index}`);
  const result = {
    type: "tool_result" as const,
    tool_use_id: "1",
    content: output.join("\n"),
  };
  const { shown, full } = resultText({ name: "other", input: {} }, result, 60);
  expect(plain(shown)).toEndWith("line 4\n… 15 more lines (ctrl+o to show)");
  expect(full).toBe(result.content);
});

test("the live part is always lower than the terminal and never too wide", () => {
  const { prompt } = startPrompt();
  prompt.set(Array(50).fill("a long line of text").join("\n"));
  const base: ScreenState = {
    status: {
      agent: "general",
      model: "some-model",
      tools: 9,
      tokens: 1_234,
      context: 0.5,
      mode: "auto",
      settings: ["effort high"],
    },
    folder: "~/project (main)",
    prompt,
    work: {
      startedAt: 0,
      tokens: () => 5,
      stopping: false,
      doing: "Running a long command",
    },
    openText: "word ".repeat(2_000),
    startsReply: true,
    activities: Array(20).fill({
      title: "Read   a",
      note: "12s",
      details: ["x".repeat(300), "y"],
    }),
    explored: Array(9).fill({ title: "Read   b", note: "3 lines" }),
    tasks: Array(15).fill({ task: "do ".repeat(99), status: "in_progress" }),
    queued: Array(9).fill("later"),
  };
  const question = new Question({
    title: "Run this command?",
    reason: "why ".repeat(300),
    choices: ["Yes", "Yes, and don't ask again for this exact command", "No"],
    preselect: true,
  });
  for (const rows of [5, 10, 24, 60])
    for (const columns of [30, 80, 200])
      for (const state of [base, { ...base, question }]) {
        const lines = renderScreen(state, { columns, rows }, 3).split("\n");
        expect(lines.length).toBeLessThan(rows);
        for (const line of lines)
          expect(Bun.stringWidth(line)).toBeLessThan(columns);
        if (state !== base && rows > 5)
          expect(lines.join("\n")).toContain("Run this command?");
      }

  const status = {
    ...base.status!,
    model: "global.anthropic.claude-haiku-5-5",
  };
  const size = { columns: 84, rows: 24 };
  const idle = { ...base, status, work: undefined, openText: "" };
  // The mode is always shown, also with a question, a hint or the menu.
  for (const state of [idle, { ...base, question }, { ...idle, hint: "Hint" }])
    expect(plain(renderScreen(state, size, 0))).toContain("● auto");
  expect(plain(renderScreen(idle, size, 0))).toContain("shift+tab");
  // Changed settings stay visible, also next to a long name of a model.
  expect(plain(renderScreen(idle, size, 0))).toContain(
    "claude-haiku-5-5 · effort high",
  );
});

const MOODS: Mood[] = [
  ...TRICKS,
  "starting",
  "idle",
  "asleep",
  "thinking",
  "reading",
  "searching",
  "editing",
  "running",
  "browsing",
  "delegating",
  "using",
  "writing",
  "asking",
  "stopping",
  "done",
  "cheering",
  "sad",
];
/** Those with something of their own next to the octopus. */
const WORK_MOODS = MOODS.slice(
  MOODS.indexOf("thinking"),
  MOODS.indexOf("stopping"),
);

/** As in a terminal with all colors, whatever runs the tests. */
function withColors(run: () => void): void {
  const { level } = color;
  color.level = 3;
  try {
    run();
  } finally {
    color.level = level;
  }
}

test("the octopus always has the same size, also while it moves", () => {
  withColors(() => {
    for (const mood of MOODS)
      for (const size of [LARGE, SMALL, STAGE])
        for (const [age, isFine] of [
          [0, true],
          [0.4, false],
          [1.3, true],
          [2.5, false],
          [60, true],
        ] as const) {
          const octopus = { mood, age, busyArms: 9, helpers: 5 };
          const lines = drawOctopus(octopus, age + 7, size, isFine);
          expect(lines).toHaveLength(size.rows);
          for (const line of lines)
            expect(Bun.stringWidth(line)).toBe(size.columns);
          expect(plain(lines.join(""))).toMatch(
            isFine ? /[\u{1fb00}-\u{1fb3b}]/u : /[▖▗▘▝▚▞]/,
          );
        }
  });
  for (const mood of MOODS)
    expect(Bun.stringWidth(octopusFace({ mood, age: 0 }, 1))).toBe(7);
});

test("each kind of work looks different, and the octopus stays in its place", () => {
  withColors(() => {
    const beside = (mood: Mood, age = 2) =>
      drawOctopus({ mood, age, helpers: 2 }, 2, STAGE, false).map((line) =>
        plain(line).slice(0, STAGE.columns - SMALL.columns),
      );
    const pictures = WORK_MOODS.map((mood) => beside(mood).join("\n"));
    expect(new Set(pictures).size).toBe(WORK_MOODS.length);
    for (const picture of pictures) expect(picture).toMatch(/[▖▗▘▝▚▞▀▄█▌▐]/);
    // Nothing is left of them when it stops.
    expect(
      beside("stopping")
        .join("")
        .replace(/[▖▗▘▝▀▄▌▐]/g, "")
        .trim(),
    ).toBe("");

    // The octopus itself is the same as without that room.
    for (const mood of ["idle", "stopping", "sad"] as const) {
      const octopus = { mood, age: 2 };
      const wide = drawOctopus(octopus, 2, STAGE, false);
      drawOctopus(octopus, 2, SMALL, false).forEach((line, row) =>
        expect(plain(wide[row])).toEndWith(plain(line)),
      );
    }
  });
});

test("what is next to the octopus turns into the next thing dot by dot", () => {
  withColors(() => {
    const before = { mood: "reading", age: 2 } as const;
    const draw = (octopus: Octopus) => {
      const lines = drawOctopus(octopus, 2, STAGE, false);
      return lines.map((line) => plain(line).slice(0, PROP_COLUMNS)).join("\n");
    };
    const after = (age: number) => draw({ mood: "editing", age, before });
    expect(after(0)).toBe(draw(before));
    expect(after(PASSAGE_SECONDS)).toBe(
      draw({ mood: "editing", age: PASSAGE_SECONDS }),
    );
    const between = after(MORPH_SECONDS / 2);
    expect(between).not.toBe(after(0));
    expect(between).not.toBe(after(MORPH_SECONDS));
  });
});

test("the octopus has the real work next to it", () => {
  const input = {
    path: "a.ts",
    old_text: "  one\n",
    new_text: "  one, two\n\n\tthree",
  };
  expect(shapesOf({ name: "edit_file", input })).toEqual([
    { indent: 2, length: 3, tone: "removed" },
    { indent: 2, length: 8, tone: "added" },
    { indent: 2, length: 5, tone: "added" },
  ]);
  const tonesOf = (output: string) =>
    shapesOf(
      { name: "run_command", input: { command: "bun test" } },
      { result: `exit code: 0\nstdout:\n${output}\nstderr:\n` },
    )!.map(({ tone }) => tone);
  expect(tonesOf("start\n3 passed\n1 failed\n0 failed")).toEqual([
    "command",
    "plain",
    "good",
    "bad",
    "plain",
  ]);
  const found = shapesOf(
    { name: "search_files", input: {} },
    { result: "src/a.ts:12: hello" },
  );
  expect(found).toEqual([{ indent: 0, length: 5, tone: "plain" }]);
  // What is not known yet is not made up.
  expect(shapesOf({ name: "read_file", input: {} })).toEqual([]);
  expect(shapesOf({ name: "github__list_issues", input: {} })).toBeUndefined();
  // Whatever a model sends, or a file has in it.
  expect(shapesOf({ name: "edit_file", input: null })).toEqual([]);
  const huge = { path: "a", content: "x".repeat(1e6) + "\n\u001b[2J" };
  const shapes = shapesOf({ name: "write_file", input: huge })!;

  withColors(() => {
    const draw = (detail?: Octopus["detail"], mood: Mood = "running") =>
      drawOctopus({ mood, age: 1, detail }, 1, STAGE, false);
    for (const line of draw({ shapes }, "editing"))
      expect(Bun.stringWidth(line)).toBe(STAGE.columns);
    const good = draw({ shapes: [], outcome: "good" });
    expect(good).not.toEqual(draw({ shapes: [], outcome: "bad" }));
    expect(good).not.toEqual(draw());
  });

  const tail = new Tail();
  for (const chunk of ["Hel", "lo\n\nyou", " there\n", "x".repeat(200)])
    tail.add(chunk);
  expect(tail.shapes.map(({ length }) => length)).toEqual([75, 75, 50]);
});

test("the confetti only says what is true", () => {
  const after = (
    command: string,
    { ok = true, output = "", word = "DONE" as Word } = {},
  ) =>
    wordAfter(
      { name: "run_command", input: { command } },
      ok,
      `exit code: 0\nstdout:\n${output}\nstderr:\n`,
      word,
    );
  for (const command of [
    "bun test",
    "cd app && npm run test:unit",
    "CI=1 npx jest",
  ])
    expect(after(command)).toBe("PASSED");
  expect(after("bun test", { ok: false, word: "PASSED" })).toBe("DONE");
  expect(after("bun test | tail", { output: "2 failed" })).toBe("DONE");
  expect(after("cat test/a.ts")).toBe("DONE");
  expect(after("ls", { word: "PASSED" })).toBe("PASSED");
  expect(after("git push origin main")).toBe("SHIPPED");
  expect(after("git push --dry-run")).toBe("DONE");
  const edit = { name: "edit_file", input: {} };
  expect(wordAfter(edit, true, "", "PASSED")).toBe("DONE");
});

test("the confetti comes together to a word where there is room for it", () => {
  withColors(() => {
    const band = (columns: number, word: Word, age = 2.8) =>
      drawOctopus(
        { mood: "cheering", age, word },
        age,
        { columns, rows: SMALL.rows },
        false,
      ).map((line) => plain(line).slice(0, columns - SMALL.columns));
    for (const word of ["DONE", "PASSED", "SHIPPED"] as const) {
      expect(band(100, word)[1].trim()).not.toBe("");
      expect(band(100, word)[5].trim()).toBe("");
    }
    expect(band(100, "DONE")).not.toEqual(band(100, "PASSED"));
    expect(band(100, "PASSED", 2.7)).toEqual(band(100, "PASSED", 2.8));
    expect(band(50, "SHIPPED").join("").trim()).toBe("");
  });
});

test("confetti flies over the whole width, and none is left at the end", () => {
  withColors(() => {
    const size = { columns: 100, rows: SMALL.rows };
    const pieces = (age: number) =>
      drawOctopus({ mood: "cheering", age }, age, size, false).map((line) =>
        plain(line).slice(0, size.columns - SMALL.columns),
      );
    expect(pieces(0).join("").trim()).toBe("");
    const flying = pieces(1.5);
    expect(flying.join("").replaceAll(" ", "").length).toBeGreaterThan(40);
    expect(flying.some((line) => line.slice(0, 20).trim() !== "")).toBe(true);
    expect(pieces(LASTS.cheering!).join("").trim()).toBe("");
  });
});

test("every tool has its picture, also those of plugins", () => {
  const moodOf = (name: string) => moodFor({ name });
  expect(moodOf("read_file")).toBe("reading");
  expect(moodOf("search_files")).toBe("searching");
  expect(moodOf("write_file")).toBe("editing");
  expect(moodOf("run_command")).toBe("running");
  expect(moodOf("fetch_url")).toBe("browsing");
  expect(moodOf("github__list_issues")).toBe("using");
  expect(moodOf("constructor")).toBe("using");
});

test("the octopus never makes the screen too high or too wide", () => {
  const { prompt } = startPrompt();
  const status = {
    agent: "general",
    model: "some-model",
    tools: 9,
    tokens: 0,
    context: 0,
    mode: "manual" as const,
    settings: [],
  };
  const idle: ScreenState = {
    status,
    folder: "~/project",
    prompt,
    openText: "",
    startsReply: true,
    activities: [],
    explored: [],
    tasks: [],
    queued: [],
  };
  const work = {
    startedAt: 0,
    tokens: () => 5,
    stopping: false,
    doing: "Thinking…",
  };
  const tasks = Array(9).fill({ task: "do it", status: "pending" });
  const question = new Question({
    title: "Run this?",
    reason: "",
    choices: ["Yes", "No"],
    preselect: true,
  });
  withColors(() => {
    for (const mood of MOODS)
      for (const state of [
        { ...idle, status: undefined },
        { ...idle, isNew: true },
        idle,
        { ...idle, work, tasks },
        { ...idle, work, question },
      ])
        for (const rows of [5, 10, 15, 24, 40])
          for (const columns of [30, 80, 150]) {
            const octopus = { mood, age: 1 };
            const size = { columns, rows };
            const lines = renderScreen({ ...state, octopus }, size, 3).split(
              "\n",
            );
            expect(lines.length).toBeLessThan(rows);
            for (const line of lines)
              expect(Bun.stringWidth(line)).toBeLessThan(columns);
          }
    // The panel of an editor is often this low.
    const isNew = { ...idle, isNew: true, octopus: { mood: "idle", age: 1 } };
    const low = renderScreen(
      isNew as ScreenState,
      { columns: 80, rows: 15 },
      1,
    );
    expect(plain(low)).toContain("Raharness v");
    expect(plain(low)).toMatch(/~\[.+\]-|-\[.+\]~/);
    // A light moves over the text without changing it.
    for (const part of [0, 0.3, 1]) {
      expect(plain(shine("Working…", part))).toBe("Working…");
      expect(plain(shine("─", part, 12))).toBe("─");
    }
  });
});

test("only the last lines that fit are written again", () => {
  const lines = ["one", "a".repeat(11), "", "two"];
  expect(lastLines(lines, 5, 1)).toEqual(["two"]);
  // The long line takes three rows, so it does not fit.
  expect(lastLines(lines, 5, 4)).toEqual(["", "two"]);
  expect(lastLines(lines, 5, 5)).toEqual(lines.slice(1));
  expect(lastLines(lines, 5, 50)).toEqual(lines);
  expect(lastLines(lines, 5, -3)).toEqual([]);
});

test("the results of steps line up, unless a step is too long", () => {
  const short = stepLine("✓ Read   a.ts", "9 lines", 120);
  const other = stepLine("✓ Search hello", "1 match", 120);
  expect(Bun.stringWidth(short)).toBe(Bun.stringWidth(other));
  expect(plain(short)).toEndWith("9 lines");
  const long = plain(stepLine("x".repeat(200), "9 lines", 60));
  expect(long).toEndWith("…  9 lines");
  expect(long).toHaveLength(60);
});

test("says which lines of a file were read", () => {
  const read = (input: object, content: string) =>
    resultText(
      { name: "read_file", input: { path: "a", ...input } },
      { type: "tool_result", tool_use_id: "1", content },
      60,
    ).shown;
  expect(read({}, "a\nb\n")).toBe("2 lines");
  expect(read({}, "")).toBe("0 lines");
  expect(read({ offset: 120 }, "a\nb\n")).toBe("lines 120–121");
  expect(read({ offset: 7 }, "a\n")).toBe("line 7");
  const cut = "a\nb\n[truncated: more lines follow, continue with offset 3]";
  expect(read({}, cut)).toBe("lines 1–2");
});

test("nothing jumps when work begins, quick calls run, or work ends", () => {
  const { prompt } = startPrompt();
  const idle: ScreenState = {
    status: {
      agent: "general",
      model: "some-model",
      tools: 9,
      tokens: 0,
      context: 0,
      mode: "manual",
      settings: [],
    },
    folder: "~/project",
    prompt,
    openText: "",
    startsReply: true,
    activities: [],
    explored: [],
    tasks: [],
    queued: [],
    octopus: { mood: "idle", age: 1 },
  };
  const work = {
    startedAt: 0,
    tokens: () => 5,
    stopping: false,
    doing: "Running bun test",
  };
  const activities = [
    { title: "Run    bun test", note: "12s", details: ["3 pass", "4 pass"] },
  ];
  const draw = (state: ScreenState) =>
    plain(renderScreen(state, { columns: 100, rows: 30 }, 1)).split("\n");
  withColors(() => {
    const { length } = draw(idle);
    expect(draw({ ...idle, work })).toHaveLength(length);
    const quick = [{ title: "Read   a.ts" }];
    expect(draw({ ...idle, work, activities: quick })).toHaveLength(length);
    const done = { ...idle, octopus: { mood: "done", age: 1 } as const };
    expect(draw(done)).toHaveLength(length);
    const cheering = {
      ...idle,
      octopus: { mood: "cheering", age: 1 } as const,
    };
    expect(draw(cheering)).toHaveLength(length);
    // A part that is typed by number is shown, also under the confetti.
    const parts = ["Cover", "Revenue"].map((name) => ({
      name,
      state: "checked" as const,
      kind: "text" as const,
    }));
    const outline = { parts, isLive: false, pointed: 2 };
    expect(draw({ ...cheering, outline }).join("\n")).toContain("#2 Revenue");
    // With props to its left, the octopus itself does not move.
    const still = { mood: "stopping", age: 9 } as const;
    const rowsOf = (state: ScreenState) =>
      draw({ ...state, octopus: still }).slice(1, 1 + SMALL.rows);
    const free = rowsOf(idle);
    rowsOf({ ...idle, work }).forEach((line, row) =>
      expect(line.slice(71)).toBe(free[row].slice(71)),
    );

    const lines = draw({
      ...idle,
      work,
      activities,
      explored: [{ title: "Read   a.ts", note: "9 lines" }],
    }).join("\n");
    expect(lines).toMatch(/✓ Read {3}a\.ts +9 lines/);
    expect(lines).toMatch(/Run {4}bun test +12s.*\n {2}│ 3 pass/);
    expect(lines).toContain("\n  │ 4 pass");
    expect(lines).toContain("Running bun test");
  });
});

test("steps have room between them, unless the window is low", () => {
  const state: ScreenState = {
    status: {
      agent: "general",
      model: "some-model",
      tools: 9,
      tokens: 0,
      context: 0,
      mode: "manual",
      settings: [],
    },
    folder: "~/project",
    prompt: startPrompt().prompt,
    openText: "",
    startsReply: true,
    work: { startedAt: 0, tokens: () => 5, stopping: false, doing: "Reading" },
    explored: ["a.ts", "b.ts"].map((title) => ({ title })),
    activities: [{ title: "c.ts" }],
    tasks: [],
    queued: [],
  };
  const draw = (rows: number) =>
    plain(renderScreen(state, { columns: 80, rows }, 1));
  expect(draw(30)).toMatch(/✓ a\.ts\n│\n✓ b\.ts\n│\n\S c\.ts\n/);
  // Nothing is left out for the sake of the room.
  const low = [11, 10, 9].map(draw);
  expect(low.some((text) => /✓ a\.ts\n✓ b\.ts\n\S c\.ts\n/.test(text))).toBe(
    true,
  );
});

test("what a question is about stays visible in a low window", () => {
  const { prompt } = startPrompt();
  const question = new Question({
    title: "Run this command?",
    reason: "a long explanation ".repeat(30),
    choices: ["Yes", "Always", "No"],
    preselect: true,
  });
  const state: ScreenState = {
    status: {
      agent: "general",
      model: "some-model",
      tools: 9,
      tokens: 0,
      context: 0,
      mode: "manual",
      settings: [],
    },
    folder: "~/project",
    prompt,
    question,
    openText: "",
    startsReply: true,
    activities: [],
    explored: [],
    tasks: [],
    queued: [],
  };
  const lines = renderScreen(state, { columns: 80, rows: 15 }, 1).split("\n");
  // With the row below that stays free, two are left for what is above.
  expect(lines.length).toBeLessThanOrEqual(12);
  expect(plain(lines.join("\n"))).toContain("a long explanation");
});

test("the octopus is even on both sides when it looks ahead", () => {
  const mirrored: Record<string, string> = {
    "▘": "▝",
    "▖": "▗",
    "▌": "▐",
    "▚": "▞",
    "▛": "▜",
    "▙": "▟",
  };
  for (const [left, right] of Object.entries(mirrored)) mirrored[right] = left;
  withColors(() => {
    for (const size of [SMALL, LARGE]) {
      const octopus = { mood: "idle", age: 60 } as const;
      for (const line of drawOctopus(octopus, 1, size, false)) {
        // Which of its two colors a character is drawn in makes no difference.
        const shape = plain(line).trim();
        if (!shape) continue;
        expect([shape.at(0), mirrored[shape.at(0)!] ?? shape.at(0)]).toContain(
          mirrored[shape.at(-1)!] ?? shape.at(-1),
        );
        const start = plain(line).search(/\S/);
        expect(plain(line).trimEnd()).toHaveLength(size.columns - start);
      }
    }
  });
});

test("folded lines are written again from the top, and only those", () => {
  let output = "";
  const display = new Display((codes) => (output += codes));
  const draw = (frame: string[], columns: number) => {
    output = "";
    display.draw(frame, { columns, rows: 6 });
    return output;
  };
  display.print("first\nsecond\nthird\nfourth");
  expect(draw(["-".repeat(9), "prompt"], 10)).toContain("first\r\nsecond");
  expect(draw(["-".repeat(9), "prompt"], 10)).toBe("");
  // Nothing is folded when the window gets wider.
  display.resized(20);
  expect(draw(["-".repeat(19), "prompt"], 20)).not.toContain("\u001b[H");
  display.resized(10);
  // It got wider again, but what is on the screen was moved around.
  display.resized(20);
  const again = draw(["-".repeat(19), "prompt"], 20);
  expect(again).toContain("\u001b[H\u001b[Jsecond\r\nthird\r\nfourth\r\n");
  expect(again).not.toContain("first");
  // What was not written yet is not left out, even if there is no room.
  display.print("1\n2\n3\n4\n5\n6");
  display.resized(10);
  expect(draw(["prompt"], 10)).toContain("\u001b[H\u001b[J1\r\n2\r\n3");
});

test("the octopus moves smoothly from one mood to the next", () => {
  let time = 10;
  const mascot = new Mascot(() => time);
  mascot.workStarted();
  mascot.now("thinking");
  time += 2;
  const last = mascot.now("thinking");
  const next = mascot.now("asking");
  expect(next).toMatchObject({ mood: "asking", age: 0 });
  expect(next.before).toMatchObject({ mood: "thinking", age: last.age });
  withColors(() => {
    // At first it is where it was, and in the end nothing is left of that.
    const gaze = 0;
    const draw = (octopus: Octopus) => drawOctopus(octopus, 5, LARGE).join();
    const { before } = next;
    const arms = (picture: string) => plain(picture).replaceAll("▀", "▄");
    expect(arms(draw({ ...next, gaze }))).toBe(
      arms(draw({ ...before!, gaze })),
    );
    expect(draw({ mood: "idle", age: PASSAGE_SECONDS, gaze, before })).toBe(
      draw({ mood: "idle", age: PASSAGE_SECONDS, gaze }),
    );
  });
});

test("another piece of the same work begins anew, and a tour shows all", () => {
  let time = 0;
  const mascot = new Mascot(() => time);
  const after = (seconds: number, id?: string) => {
    time += seconds;
    return mascot.now(id ? "reading" : undefined, id ? { id } : undefined);
  };
  mascot.workStarted();
  after(1, "a");
  expect(after(1, "a")).toMatchObject({ age: 1, detail: { id: "a" } });
  expect(after(0, "b")).toMatchObject({
    age: 0,
    detail: { id: "b" },
    before: { mood: "reading", detail: { id: "a" } },
  });

  mascot.tour();
  const seen = new Set<Mood>();
  for (let step = 0; step < 800; step++) seen.add(after(0.05).mood);
  for (const mood of [...WORK_MOODS, "cheering", "idle"] as const)
    expect(seen).toContain(mood);
  expect(trickIn("/octo tour")).toBe("tour");
});

test("the octopus follows the work, performs tricks and falls asleep", () => {
  let time = 0;
  const mascot = new Mascot(() => time);
  const moodAfter = (seconds: number, fitting?: Mood) => {
    time += seconds;
    return mascot.now(fitting).mood;
  };
  mascot.perform("wave", true);
  expect(moodAfter(0)).toBe("starting");
  expect(moodAfter(LASTS.starting! + 0.1)).toBe("wave");
  expect(moodAfter(LASTS.wave! + 0.1)).toBe("idle");
  expect(mascot.isMoving(false)).toBe(true);
  time += 30;
  // It has to be drawn until its arms are at rest.
  expect(mascot.isMoving(false)).toBe(true);
  expect(moodAfter(0)).toBe("asleep");
  expect(mascot.isMoving(false)).toBe(true);
  // Nothing is drawn while it sleeps.
  expect(moodAfter(PASSAGE_SECONDS + 0.1)).toBe("asleep");
  expect(mascot.isMoving(false)).toBe(false);
  mascot.noticed();
  expect(moodAfter(0)).toBe("idle");

  mascot.workStarted();
  expect(moodAfter(1, "thinking")).toBe("thinking");
  // A quick call does not make it twitch, but a question comes at once.
  expect(moodAfter(0.1, "reading")).toBe("thinking");
  expect(moodAfter(0.6, "reading")).toBe("reading");
  expect(moodAfter(0.1, "asking")).toBe("asking");
  expect(mascot.isMoving(true)).toBe(true);
  time += 10;
  expect(mascot.isMoving(true)).toBe(false);

  mascot.perform("done");
  expect(moodAfter(0.1)).toBe("done");
  expect(moodAfter(3)).toBe("idle");
  expect(trickIn("/octo Dance")).toBe("dance");
  expect(TRICKS as readonly unknown[]).toContain(trickIn("/octo"));
  expect(trickIn("/octopus")).toBeUndefined();
  expect(trickIn("dance")).toBeUndefined();
});

test("Ctrl-R finds earlier messages and never sends one by itself", () => {
  const { prompt, type, press } = startPrompt();
  prompt.remember("fix the login page");
  prompt.remember("write a poem");
  prompt.rememberEarlier(["fix the tests of the login", "older"]);
  type("half a thought");
  press({ ctrl: true }, "r");
  type("login fix");
  expect(prompt.menu.map(({ label }) => label)).toEqual([
    "fix the login page",
    "fix the tests of the login",
  ]);
  press({ downArrow: true });
  expect(press({ return: true })).toBeUndefined();
  expect(prompt.draft.text).toBe("fix the tests of the login");
  expect(prompt.canClose).toBe(false);

  press({ ctrl: true }, "r");
  type("nothing like this");
  expect(press({ return: true })).toBeUndefined();
  press({ escape: true });
  expect(prompt.draft.text).toBe("fix the tests of the login");
  expect(press({ return: true })!.text).toBe("fix the tests of the login");
});

test("the terminal's background decides the tints", () => {
  expect(backgroundIn("\u001b]11;rgb:1e1e/2020/ffff\u001b\\")).toEqual([
    30, 32, 255,
  ]);
  expect(backgroundIn("\u001b]11;rgb:ff/00/80\u0007")).toEqual([255, 0, 128]);
  expect(backgroundIn("\u001b[?62;c")).toBeUndefined();
});

test("a change on colored backgrounds has the same text, in full rows", async () => {
  await enterWorkspace();
  await Bun.write(
    "a.ts",
    'const a = "one";\n/* a\n   b */\n\tif (a) call(a);\nend();\n',
  );
  const change = await plannedChange("edit_file", {
    path: "a.ts",
    old_text: '"one";\n/* a',
    new_text: '"two \u202e";\n/* a wide 日本 comment',
  });
  const untinted = plain(formatChange(change, 24, "a.ts"));
  theme.tints = tintsFor([0, 0, 0]);
  try {
    const rows = plain(formatChange(change, 24, "a.ts")).split("\n");
    expect(rows.map((row) => row.trimEnd()).join("\n")).toBe(
      untinted.replace(/ +$/gm, ""),
    );
    for (const row of rows.filter((each) => /^\d [+-]/.test(each)))
      expect(Bun.stringWidth(row)).toBe(24);
  } finally {
    theme.tints = undefined;
  }
});

test("notifies only a user who has looked away", () => {
  let written = "";
  const signals = new Signals((codes) => void (written += codes));
  const now = spyOn(performance, "now");
  try {
    const start = performance.now();
    signals.keyPressed();
    signals.notify("Done");
    expect(written).not.toContain("Done");
    now.mockReturnValue(start + 60_000);
    signals.notify("Done");
    expect(written).toContain("\u001b]9;Done\u0007");
    signals.keyPressed();
    signals.notify("Again");
    expect(written).not.toContain("Again");
  } finally {
    now.mockRestore();
  }
  // Leaves the window's title as it was.
  signals.close();
  expect(written.startsWith("\u001b[22;0t")).toBe(true);
  expect(written.endsWith("\u001b[23;0t")).toBe(true);
});

test("a task list is complete and valid, or not shown", () => {
  const tasks = [
    { task: "Read", status: "done" },
    { task: "Write", status: "in_progress" },
  ];
  expect(tasksIn({ tasks })).toEqual(tasks as ReturnType<typeof tasksIn>);
  expect(tasksIn({ tasks: [] })).toBeUndefined();
  expect(
    tasksIn({ tasks: [{ task: "Read", status: "maybe" }] }),
  ).toBeUndefined();
  expect(updateTasks.readOnly).toBe(true);
});
