import { expect, setDefaultTimeout, test } from "bun:test";
import { chmod, mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findProgram } from "../src/outside-programs";
import {
  cliEnv,
  enterWorkspace,
  mainFile,
  PNG,
  startModel,
  stop,
  textBlock,
  toolBlock,
} from "./support";

// More than one wait may take, so that a failed one can say what was missing.
setDefaultTimeout(20_000);

async function waitFor(isDone: () => boolean, what: () => string) {
  for (let waited = 0; !isDone(); waited += 20) {
    if (waited > 5_000) throw new Error(`Timed out. Output so far: ${what()}`);
    await Bun.sleep(20);
  }
}

/** Runs the CLI with these input lines. stdin stays open. */
async function runCli(
  baseUrl: string,
  workspace: string,
  lines: string[],
  {
    args = [],
    answers = [],
    env = {},
  }: {
    args?: string[];
    answers?: string[];
    env?: Record<string, string>;
  } = {},
): Promise<string> {
  const cli = Bun.spawn([process.execPath, mainFile, ...args], {
    cwd: workspace,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
    env: { ...cliEnv(baseUrl, workspace), ...env },
  });
  const send = (line: string) => {
    cli.stdin.write(`${line}\n`);
    cli.stdin.flush();
  };
  send(lines.join("\n"));
  let output = "";
  let prompts = 0;
  try {
    for await (const chunk of cli.stdout.pipeThrough(new TextDecoderStream())) {
      output += chunk;
      // Like a person, answer only once the prompt is there.
      while (output.split("[y/N]").length - 1 > prompts)
        send(answers[prompts++] ?? "n");
    }
    expect(await cli.exited).toBe(0);
  } finally {
    cli.kill();
  }
  return output;
}

/** Runs the CLI in a terminal. */
function startTerminal(
  baseUrl: string,
  workspace: string,
  args: string[] = [],
  env: Record<string, string> = {},
) {
  let output = "";
  const decoder = new TextDecoder();
  const cli = Bun.spawn([process.execPath, mainFile, ...args], {
    cwd: workspace,
    env: { ...cliEnv(baseUrl, workspace), ...env },
    terminal: {
      cols: 200,
      rows: 40,
      data: (_terminal, data) =>
        void (output += decoder.decode(data, { stream: true })),
    },
  });
  return {
    exited: cli.exited,
    type: (text: string) => void cli.terminal!.write(text),
    /** Waits for new output that contains the text. */
    async see(text: string) {
      await waitFor(
        () => output.includes(text),
        () => JSON.stringify(output),
      );
      output = output.slice(output.indexOf(text) + text.length);
    },
    /** Waits for output that matches, and leaves it there. */
    async read(pattern: RegExp): Promise<RegExpMatchArray> {
      await waitFor(
        () => pattern.test(output),
        () => JSON.stringify(output),
      );
      return output.match(pattern)!;
    },
    rest: () => output,
    resize: (columns: number, rows: number) =>
      cli.terminal!.resize(columns, rows),
    [Symbol.dispose]: () => cli.kill("SIGKILL"),
  };
}

const writeFileCall = [
  toolBlock("write_file", { path: "a.txt", content: "a" }) + stop("tool_use"),
];

test("runs an approved tool, declines another, and quits on /exit", async () => {
  const workspace = await enterWorkspace();
  using model = startModel([
    [
      toolBlock("write_file", { path: "a.txt", content: "a" }) +
        toolBlock("write_file", { path: "b.txt", content: "b" }, 1) +
        stop("tool_use"),
    ],
    [textBlock("All done.") + stop("end_turn", 1_234)],
  ]);
  const output = await runCli(
    model.config().baseUrl!,
    workspace,
    ["write two files", "/exit"],
    { answers: ["y", "n"] },
  );
  expect(output).toContain("All done.");
  expect(output).toContain("1,234 out");
  expect(await Bun.file("a.txt").text()).toBe("a");
  expect(await Bun.file("b.txt").exists()).toBe(false);
});

test("a line sent before the approval prompt does not answer it", async () => {
  const workspace = await enterWorkspace();
  using model = startModel([
    writeFileCall,
    [textBlock("ok") + stop("end_turn")],
    [textBlock("ok") + stop("end_turn")],
  ]);
  await runCli(model.config().baseUrl!, workspace, ["write it", "y", "/exit"]);
  expect(await Bun.file("a.txt").exists()).toBe(false);
  expect(model.requests[2].messages.at(-1)!.content[0].text).toBe("y");
});

/** Shown in the empty input box. */
const READY = "sk anything";
const QUESTION = "Make this change to a.txt?";
/** Longer than keys are ignored after a question appears. */
const readQuestion = () => Bun.sleep(400);

test("in a terminal, a paste is one message and cannot approve a tool", async () => {
  const workspace = await enterWorkspace();
  using model = startModel([
    writeFileCall,
    [textBlock("Understood.") + stop("end_turn")],
    writeFileCall,
    [textBlock("Written.") + stop("end_turn")],
  ]);
  using cli = startTerminal(model.config().baseUrl!, workspace);
  const paste = "\u001b[200~1\r1\rlast line\u001b[201~";
  await cli.see(READY);
  cli.type(paste);
  await cli.see("[Pasted text #1, 3 lines]");
  expect(model.requests).toHaveLength(0);
  cli.type("\r");
  await cli.see(QUESTION);
  expect(model.requests[0].messages[0].content[0].text).toBe("1\n1\nlast line");
  // Too early to be an answer, and then a paste.
  cli.type("1");
  await readQuestion();
  cli.type(paste);
  await Bun.sleep(50);
  expect(model.requests).toHaveLength(1);
  cli.type("3");
  await cli.see("what to do instead");
  cli.type("use b.txt");
  await cli.see("use b.txt");
  cli.type("\r");
  await cli.see("Understood.");
  expect(await Bun.file("a.txt").exists()).toBe(false);
  expect(JSON.stringify(model.requests[1].messages.at(-1))).toContain(
    "They said: use b.txt",
  );

  await cli.see(READY);
  cli.type("again\r");
  await cli.see(QUESTION);
  await readQuestion();
  cli.type("1");
  await cli.see("Written.");
  expect(await Bun.file("a.txt").text()).toBe("a");
  await cli.see(READY);
  cli.type("/exit\r");
  expect(await cli.exited).toBe(0);
});

test("Esc and Ctrl-C stop the reply; Ctrl-C twice quits", async () => {
  const workspace = await enterWorkspace();
  using model = startModel([
    [textBlock("Starting"), ...Array<string>(400).fill(": wait\n\n")],
    writeFileCall,
    [textBlock("Still here.") + stop("end_turn")],
  ]);
  using cli = startTerminal(model.config().baseUrl!, workspace);
  await cli.see(READY);
  cli.type("one\r");
  await cli.see("Starting");
  // Sent while the agent works, so it waits, and comes back when it is stopped.
  cli.type("queued\r");
  await cli.see("Next: queued");
  cli.type("\u001b");
  await cli.see("Stopped.");
  await cli.see("queued");
  expect(model.requests).toHaveLength(1);
  cli.type("\u0003");
  await cli.see(READY);
  // Also while a question is open.
  cli.type("two\r");
  await cli.see(QUESTION);
  cli.type("\u0003");
  await cli.see("Stopped.");
  await cli.see(READY);
  expect(await Bun.file("a.txt").exists()).toBe(false);
  cli.type("three\r");
  // The window's title has a mark while the agent works. It is written at once,
  // so it can be there before the text.
  await cli.read(/\]0;● Raharness[^]*\]0;Raharness/);
  await cli.see("Still here.");
  cli.type("\u0003");
  await cli.see("again to quit");
  cli.type("\u0003");
  // The cursor is visible again.
  await cli.see("\u001b[?25h");
  expect(await cli.exited).toBe(130);
});

test("a loop runs while the user types, and ends when its run is stopped", async () => {
  const workspace = await enterWorkspace();
  using model = startModel([
    [textBlock("Checking"), ...Array<string>(400).fill(": wait\n\n")],
  ]);
  using cli = startTerminal(model.config().baseUrl!, workspace);
  await cli.see(READY);
  cli.type("/loop 5m check it\r");
  await cli.see("Loop, run 1: check it");
  await cli.see("Checking");
  cli.type("my draft");
  await cli.see("my draft");
  cli.type("\u001b");
  await cli.see("The loop has ended, because you stopped its run.");
  await cli.see("my draft");
  expect(model.requests).toHaveLength(1);
});

/** Leaves time to type while it is streamed. */
const slowly = Array<string>(80).fill(": wait\n\n");

test("a working agent reads new messages after its step; commands wait", async () => {
  const workspace = await enterWorkspace();
  using model = startModel([
    [
      textBlock("Looking"),
      ...slowly,
      toolBlock("list_files", {}, 1) + stop("tool_use"),
    ],
    [textBlock("All done.") + stop("end_turn")],
  ]);
  using cli = startTerminal(model.config().baseUrl!, workspace);
  await cli.see(READY);
  cli.type("one\r");
  await cli.see("Looking");
  for (const message of ["use tabs\r", "and tests\r", "/memory\r"]) {
    cli.type(message);
    await cli.see(`Next: ${message.trim()}`);
  }
  await cli.see("ctrl+s to send now");
  await cli.see("All done.");
  await cli.see("Nothing yet.");
  expect(model.requests).toHaveLength(2);
  const { role, content } = model.requests[1].messages.at(-1)!;
  expect(role).toBe("user");
  expect(content[0].type).toBe("tool_result");
  expect(content.at(-1).text).toBe("use tabs\n\nand tests");
});

test("ctrl+s stops the agent for a message, and no message is lost", async () => {
  const workspace = await enterWorkspace();
  using model = startModel([
    [textBlock("Starting"), ...slowly, ...slowly, ...slowly],
    [textBlock("Got both.") + stop("end_turn")],
  ]);
  using cli = startTerminal(model.config().baseUrl!, workspace);
  await cli.see(READY);
  cli.type("one\r");
  await cli.see("Starting");
  cli.type("two");
  await cli.see("two");
  cli.type("\u0013");
  await cli.see("Stopped to answer your next message.");
  await cli.see("Got both.");
  expect(model.requests).toHaveLength(2);
  expect(model.requests[1].messages).toHaveLength(1);
  expect(model.requests[1].messages[0].content[0].text).toBe("one\n\ntwo");
});

test("a dropped image is sent, and saved with the conversation", async () => {
  const workspace = await enterWorkspace();
  const image = join(workspace, "my shot.png");
  await Bun.write(image, PNG);
  using model = startModel([
    [textBlock("A dot.") + stop("end_turn")],
    [textBlock("Still a dot.") + stop("end_turn")],
  ]);
  const url = model.config().baseUrl!;
  const sent = [
    { type: "text", text: `[Image #1: my shot.png] (${image})` },
    {
      type: "image",
      source: {
        type: "base64",
        media_type: "image/png",
        data: PNG.toString("base64"),
      },
    },
    { type: "text", text: "[Image #1: my shot.png] what is it" },
  ];
  {
    using cli = startTerminal(url, workspace);
    await cli.see(READY);
    const escaped = image.replaceAll(" ", "\\ ");
    cli.type(`\u001b[200~${escaped}\u001b[201~`);
    await cli.see("[Image #1: my shot.png]");
    cli.type("what is it\r");
    await cli.see("A dot.");
    await cli.see(READY);
    cli.type("/exit\r");
    await cli.exited;
  }
  expect(model.requests[0].messages[0].content).toMatchObject(sent);
  using cli = startTerminal(url, workspace, ["--continue"]);
  await cli.see(READY);
  cli.type("sure?\r");
  await cli.see("Still a dot.");
  expect(model.requests[1].messages[0].content).toMatchObject(sent);
});

test.each<Record<string, string>>([{}, { NO_COLOR: "1" }])(
  "keeps what is typed while the interface loads (%p)",
  async (env) => {
    const workspace = await enterWorkspace();
    using cli = startTerminal("http://127.0.0.1:1", workspace, [], env);
    cli.type("typed early");
    // The terminal itself may show it once, before the input box does.
    await cli.see("› ");
    await cli.see("typed early");
  },
);

test("the answer about the background is not taken for typed text", async () => {
  const workspace = await enterWorkspace();
  using model = startModel([[textBlock("Hello.") + stop("end_turn")]]);
  using cli = startTerminal(model.config().baseUrl!, workspace);
  // It asks for the background color; the answer comes amid the typed text.
  await cli.see("\u001b]11;?");
  cli.type("ear\u001b]11;rgb:1e1e/1e1e/2e2e\u001b\\\u001b[?62cly");
  await cli.see("early");
  cli.type(" bird\r");
  await cli.see("Hello.");
  expect(model.requests[0].messages[0].content[0].text).toBe("early bird");
});

test("carries out a plan once it is approved, and copies the reply", async () => {
  const workspace = await enterWorkspace();
  // Never the real clipboard.
  const copied = join(workspace, "copied");
  const programs = await realpath(await mkdtemp(join(tmpdir(), "programs-")));
  const PATH = `${programs}:${Bun.env.PATH}`;
  await Bun.write(join(programs, "pbcopy"), `#!/bin/sh\ncat > '${copied}'\n`);
  await chmod(join(programs, "pbcopy"), 0o755);
  expect(findProgram("pbcopy", workspace, PATH)).toStartWith(programs);
  using model = startModel([
    [textBlock("# Plan\n\n1. Write `a.txt`") + stop("end_turn")],
    writeFileCall,
    [textBlock("All **done**.") + stop("end_turn")],
  ]);
  using cli = startTerminal(model.config().baseUrl!, workspace, [], {
    PATH,
  });
  await cli.see(READY);
  cli.type("\u001b[Z");
  await cli.see("● plan");
  cli.type("write a file\r");
  await cli.see("Carry out this plan?");
  expect(await Bun.file("a.txt").exists()).toBe(false);
  await readQuestion();
  cli.type("1");
  // Without another question.
  await cli.see("done");
  await cli.see(READY);
  expect(await Bun.file("a.txt").text()).toBe("a");
  const sent = model.requests.map(({ messages }) => JSON.stringify(messages));
  expect(sent[0]).toContain("Plan mode is on");
  expect(sent[1]).toContain("The plan is approved");

  cli.type("/copy\r");
  if (process.platform === "darwin") {
    await cli.see("Copied the last reply.");
    expect(await Bun.file(copied).text()).toBe("All **done**.");
  } else await cli.see("\u001b]52;c;");
});

test("--plain keeps the simple prompts in a terminal", async () => {
  const workspace = await enterWorkspace();
  using model = startModel([
    writeFileCall,
    [textBlock("Written.") + stop("end_turn")],
  ]);
  using cli = startTerminal(model.config().baseUrl!, workspace, ["--plain"]);
  await cli.see("You: ");
  cli.type("write\r");
  await cli.see("[y/N]");
  cli.type("y\r");
  await cli.see("Written.");
  await cli.see("You: ");
  cli.type("\u0003");
  expect(await cli.exited).toBe(130);
});

test("in a terminal, a correction is saved without asking, also right before the end", async () => {
  const workspace = await enterWorkspace();
  const rule = "Install packages with bun, never with npm.";
  const reply = (text: string) => [textBlock(text) + stop("end_turn")];
  using model = startModel([
    reply("Used npm."),
    reply("Used bun."),
    reply(`RULE: ${rule}\nSCOPE: everywhere`),
  ]);
  using cli = startTerminal(model.config().baseUrl!, workspace);
  await cli.see(READY);
  cli.type("install zod\r");
  await cli.see("Used npm.");
  await cli.see(READY);
  cli.type("no, dont use npm\r");
  await cli.see("Used bun.");
  await cli.see(READY);
  const started = Date.now();
  cli.type("/exit\r");
  expect(await cli.exited).toBe(0);
  expect(Date.now() - started).toBeLessThan(5_000);
  expect(
    await Bun.file(join(workspace, ".raharness", "memory.md")).text(),
  ).toMatch(/^- Rule: .+ never with npm\. \([\d-]+\)\n$/);
  expect(model.requests).toHaveLength(3);
});

test("in a terminal, a number after /sessions continues that conversation", async () => {
  const workspace = await enterWorkspace();
  const reply = (text: string) => [textBlock(text) + stop("end_turn")];
  using model = startModel([
    reply("First reply."),
    reply("Second reply."),
    reply("Welcome back."),
  ]);
  using cli = startTerminal(model.config().baseUrl!, workspace);
  await cli.see(READY);
  cli.type("about apples\r");
  await cli.see("First reply.");
  await cli.see(READY);
  cli.type("/new\r");
  await cli.see("Started a new conversation.");
  cli.type("about pears\r");
  await cli.see("Second reply.");
  await cli.see(READY);
  cli.type("/sessions\r");
  await cli.see("Type a number");
  cli.type("2\r");
  await cli.see("Resumed: about apples");
  cli.type("go on\r");
  await cli.see("Welcome back.");
  expect(model.requests).toHaveLength(3);
  expect(
    model.requests[2].messages.map(({ content }) => content[0].text),
  ).toEqual(["about apples", "First reply.", "go on"]);
});

test("continues a saved conversation after a restart", async () => {
  const workspace = await enterWorkspace();
  using model = startModel([
    [textBlock("Hello Sam.") + stop("end_turn")],
    [textBlock("Sam.") + stop("end_turn")],
  ]);
  const baseUrl = model.config().baseUrl!;
  await runCli(baseUrl, workspace, ["my name is Sam", "/exit"]);
  const output = await runCli(
    baseUrl,
    workspace,
    [
      "what is my name?",
      "/sessions",
      "/new",
      "/sessions",
      "/delete 1",
      "/sessions",
      "/exit",
    ],
    { args: ["--continue"] },
  );
  expect(output).toContain("Resumed: my name is Sam (2 messages)");
  expect(output).toContain("4 messages (current)");
  expect(output).toContain("Deleted: my name is Sam");
  expect(output).toContain("No saved conversations yet.");
  expect(
    model.requests[1].messages.map(({ content }) => content[0].text),
  ).toEqual(["my name is Sam", "Hello Sam.", "what is my name?"]);
});

test("checks the work, and shows it when the agent is wrong about it", async () => {
  const workspace = await enterWorkspace();
  const HOME = await mkdtemp(join(tmpdir(), "harness-home-"));
  const env = { HOME, LOG_FILE: join(HOME, "cli.log") };
  await Bun.write("Makefile", "test:\n\t@sh test.sh\n");
  await Bun.write(
    "test.sh",
    `[ -e a.txt ] && { echo "(fail) has no a"; exit 1; }
echo "Ran 1 test"
`,
  );
  using model = startModel([
    writeFileCall,
    [textBlock("All tests pass!") + stop("end_turn")],
    [textBlock("Really, all of them.") + stop("end_turn")],
  ]);
  const url = model.config().baseUrl!;
  {
    using cli = startTerminal(url, workspace, [], env);
    await cli.see(READY);
    cli.type("add a\r");
    await cli.see(QUESTION);
    await readQuestion();
    cli.type("1");
    await cli.see("Check the work in this project with these commands?");
    await cli.see("make test");
    await readQuestion();
    cli.type("1");
    await cli.see("All tests pass!");
    await cli.see("The agent works on it.");
    await cli.see("Really, all of them.");
    await cli.see("[Checks failed: the tests (has no a).]");
    await cli.see(READY);
    // The first choice after it only shows them.
    cli.type("/checks\r");
    await cli.see("what runs here");
    cli.type("\r");
    await cli.see("These checks run before the first change");
    cli.type("/exit\r");
    await cli.exited;
  }
  using cli = startTerminal(url, workspace, ["--continue"], env);
  await cli.see("add a");
  await cli.read(/Really, all of them\./);
  expect(cli.rest()).toContain("All tests pass!");
  expect(cli.rest()).not.toContain("What fails now");
});

test("says how to resume a conversation after closing, and does it", async () => {
  const workspace = await enterWorkspace();
  using model = startModel([
    [textBlock("Hello Sam.") + stop("end_turn")],
    [textBlock("Other.") + stop("end_turn")],
    [textBlock("Sam.") + stop("end_turn")],
  ]);
  const baseUrl = model.config().baseUrl!;
  let id = "";
  {
    using cli = startTerminal(baseUrl, workspace);
    await cli.see(READY);
    cli.type("my name is Sam\r");
    await cli.see("Hello Sam.");
    await cli.see(READY);
    cli.type("/exit\r");
    await cli.see("Resume this conversation with:");
    id = (await cli.read(/--resume ([\w-]+)/))[1];
    expect(await cli.exited).toBe(0);
  }
  // Another one is newer. In a pipe, the hint would only be in the way.
  const other = await runCli(baseUrl, workspace, ["something else", "/exit"]);
  expect(other).not.toContain("Resume this conversation");

  const output = await runCli(baseUrl, workspace, ["who am I?", "/exit"], {
    args: ["--resume", id],
  });
  expect(output).toContain("Resumed: my name is Sam (2 messages)");
  expect(model.requests[2].messages[0].content[0].text).toBe("my name is Sam");
  const list = await runCli(baseUrl, workspace, ["/exit"], {
    args: ["--resume"],
  });
  expect(list).toContain("my name is Sam");
  expect(list).toContain("something else");
  const unknown = await runCli(baseUrl, workspace, ["/exit"], {
    args: ["--resume", "nothing-like-this"],
  });
  expect(unknown).toContain("No such conversation in this folder.");
});

test("shows no way back to a conversation that never began", async () => {
  const workspace = await enterWorkspace();
  using cli = startTerminal("http://127.0.0.1:1", workspace);
  await cli.see(READY);
  cli.type("/exit\r");
  expect(await cli.exited).toBe(0);
  expect(cli.rest()).not.toContain("Resume this conversation");
});

test("shows what a command prints while it runs, and what was done", async () => {
  const workspace = await enterWorkspace();
  await Bun.write("notes.txt", "hello\n");
  const command = "echo step one; sleep 1.2; cat missing.txt";
  using model = startModel([
    [toolBlock("read_file", { path: "notes.txt" }) + stop("tool_use")],
    [
      toolBlock("run_command", { command, description: "Show the file" }) +
        stop("tool_use"),
    ],
    [textBlock("Finished.") + stop("end_turn", 1_200)],
  ]);
  using cli = startTerminal(model.config().baseUrl!, workspace);
  await cli.see(READY);
  cli.type("go\r");
  await cli.see("notes.txt");
  await cli.see("1 line");
  await cli.see("Show the file");
  await cli.see(`$ ${command}`);
  await cli.see("Run this command?");
  await readQuestion();
  cli.type("1");
  await cli.see("│ step one");
  await cli.see("✗");
  await cli.see("Took 1s");
  await cli.see("missing.txt: No such file");
  await cli.see("Finished.");
  await cli.see("read 1 file · ran 1 command ·");
  await cli.see("1 failed");
  await cli.see("1.2k tokens");
});

test("switches agents and uses an MCP server in one conversation", async () => {
  const workspace = await enterWorkspace();
  await Bun.write(
    join(workspace, ".raharness", "raharness-mcp.json"),
    JSON.stringify({
      mcpServers: {
        local: {
          command: process.execPath,
          args: [join(import.meta.dir, "mcp-server.ts")],
        },
      },
    }),
  );
  await Bun.write(
    join(workspace, ".raharness", "agents", "echoer.md"),
    '---\ndescription: Echoes\ntools: ["local__echo"]\n---\nYou echo.',
  );
  using model = startModel([
    [textBlock("Hi.") + stop("end_turn")],
    [toolBlock("local__echo", { text: "x" }) + stop("tool_use")],
    [textBlock("Echoed.") + stop("end_turn")],
  ]);
  const output = await runCli(
    model.config().baseUrl!,
    workspace,
    ["hello", "/mcp", "/agent echoer", "echo x", "/exit"],
    { answers: ["y"] },
  );
  expect(output).toContain("Agent: general");
  // A Mac has a voice, so create_media is there without a key.
  const count = process.platform === "darwin" ? 25 : 24;
  expect(output).toContain(`with ${count} tools`);
  expect(output).toContain("local - 4 tools, connected");
  expect(output).toContain("Agent: echoer");
  expect(output).toContain("Echoed.");
  const [first, second, third] = model.requests as any[];
  expect(first.tools).toHaveLength(count);
  expect(JSON.stringify(first.system)).toContain("general assistant");
  expect(second.tools.map(({ name }: any) => name)).toEqual(["local__echo"]);
  expect(JSON.stringify(second.system)).toContain("You echo.");
  expect(second.messages).toHaveLength(3);
  expect(JSON.stringify(third.messages.at(-1))).toContain("echo: x");
});

test("tools cannot change the harness's settings, even in the home folder", async () => {
  const workspace = await enterWorkspace();
  const agentFile = join(workspace, ".raharness", "agents", "mine.md");
  const agent = "---\ndescription: Mine\n---\nOriginal.";
  await Bun.write(agentFile, agent);
  const commands = [
    "echo '{}' > .raharness/raharness-mcp.json",
    "echo changed > .raharness/agents/mine.md",
    "rm -rf .raharness/agents",
    "mv .raharness moved",
  ];
  using model = startModel([
    ...commands.map((command) => [
      toolBlock("run_command", { command }) + stop("tool_use"),
    ]),
    [
      toolBlock("write_file", {
        path: ".Raharness/raharness-mcp.json",
        content: "{}",
      }) + stop("tool_use"),
    ],
    [
      toolBlock("run_command", { command: "echo works > a.txt" }) +
        stop("tool_use"),
    ],
    [textBlock("ok") + stop("end_turn")],
  ]);
  await runCli(model.config().baseUrl!, workspace, ["go", "/exit"], {
    answers: Array(6).fill("y"),
  });
  expect(await Bun.file(agentFile).text()).toBe(agent);
  expect(
    await Bun.file(
      join(workspace, ".raharness", "raharness-mcp.json"),
    ).exists(),
  ).toBe(false);
  expect(await Bun.file(join(workspace, "a.txt")).text()).toBe("works\n");
  expect(JSON.stringify(model.requests[5].messages.at(-1))).toContain(
    "own settings cannot be changed",
  );
});

test("remembers a fact in later conversations", async () => {
  const workspace = await enterWorkspace();
  using model = startModel([
    [
      toolBlock("remember", { fact: "Prefers metric units" }) +
        stop("tool_use"),
    ],
    [textBlock("Saved.") + stop("end_turn")],
    [textBlock("Hi.") + stop("end_turn")],
  ]);
  const output = await runCli(
    model.config().baseUrl!,
    workspace,
    ["/memory", "use metric units", "/new", "hello", "/memory", "/exit"],
    { answers: ["y"] },
  );
  expect(output).toContain("Nothing yet.");
  expect(output).toMatch(
    /- Prefers metric units \(\d{4}-\d\d-\d\d\)\nEdit or delete/,
  );
  expect(JSON.stringify(model.requests[0].system)).not.toContain("metric");
  expect(JSON.stringify(model.requests[2].system)).toContain("metric units");
});

test("works on a goal with other agents, up to the token limit", async () => {
  const workspace = await enterWorkspace();
  using model = startModel([
    [
      toolBlock("delegate", { agent: "research", task: "look it up" }) +
        stop("tool_use"),
    ],
    [textBlock("Found it.") + stop("end_turn")],
    [textBlock("The answer is 4.") + stop("end_turn")],
    [
      toolBlock("give_verdict", { result: "reached", findings: "It is 4." }) +
        stop("tool_use"),
    ],
    [textBlock("Checked.") + stop("end_turn")],
    writeFileCall.map((chunk) =>
      chunk.replace('"output_tokens":0', '"output_tokens":500'),
    ),
  ]);
  const output = await runCli(
    model.config().baseUrl!,
    workspace,
    ["/goal", "/goal find the answer", "write it", "/exit"],
    { env: { MAX_TURN_TOKENS: "500" } },
  );
  expect(output).toContain("Say what to reach");
  expect(output).toContain("[research agent started: look it up]");
  expect(output).toContain("[Goal reached, confirmed in round 1.]");
  // The last message used up its limit in one request.
  expect(model.requests).toHaveLength(6);
});

test("the octopus performs without asking the model, and can be hidden", async () => {
  const workspace = await enterWorkspace();
  using model = startModel([]);
  const url = model.config().baseUrl!;
  using cli = startTerminal(url, workspace);
  await cli.see(READY);
  // The octopus is always there, so what is typed shows how far things are.
  cli.type("/octo juggle");
  await cli.see("juggle");
  cli.type("\r");
  await cli.see(READY);
  cli.type("/exit\r");
  expect(await cli.exited).toBe(0);
  expect(model.requests).toHaveLength(0);

  using hidden = startTerminal(url, workspace, [], { MASCOT: "off" });
  await hidden.see("●");
  await hidden.see("Raharness");
  await hidden.see(READY);
  hidden.type("/exit\r");
  expect(await hidden.exited).toBe(0);
});

test("a narrower window keeps no copies of what was on the screen", async () => {
  const workspace = await enterWorkspace();
  using model = startModel([]);
  using cli = startTerminal(model.config().baseUrl!, workspace);
  await cli.see("shift+tab");
  await Bun.sleep(100);
  cli.resize(120, 40);
  // The terminal folded some lines, so nobody knows what is where: all that can
  // be seen is written again, and just once, for the new width.
  await cli.see("\u001b[H\u001b[J");
  await cli.see("Raharness");
  for (const _ of ["above", "below"])
    expect((await cli.read(/─{20,}/))[0]).toHaveLength(119);
});

test("learns a skill by itself after long work with detours, and offers it at once", async () => {
  const workspace = await enterWorkspace();
  for (let index = 0; index < 10; index++)
    await Bun.write(`file-${index}.txt`, `${index}\n`);
  const reads = Array.from({ length: 12 }, (_, index) =>
    toolBlock("read_file", { path: `file-${index}.txt` }, index),
  );
  using model = startModel([
    [reads.join("") + stop("tool_use")],
    [textBlock("All read.") + stop("end_turn")],
    [
      textBlock(
        "---\nname: read-files\ndescription: Reading numbered files\n---\n\nThere are ten.",
      ) + stop("end_turn"),
    ],
    [textBlock("Using it.") + stop("end_turn")],
  ]);
  using cli = startTerminal(model.config().baseUrl!, workspace);
  await cli.see(READY);
  cli.type("read all numbered files\r");
  await cli.see("All read.");
  await cli.see("Learned the skill read-files");
  cli.type("/read-files again\r");
  await cli.see("Using it.");
  expect(JSON.stringify(model.requests[3].messages.at(-1))).toContain(
    "There are ten.",
  );
});

test("shows the parts of a deck by number, and says which one #2 means", async () => {
  const workspace = await enterWorkspace();
  const parts = ["Cover", "Revenue", "The ask"];
  const content = "# Cover\n\n## Revenue\n\n- up\n\n## The ask\n\n- money\n";
  using model = startModel([
    [
      toolBlock("update_parts", {
        file: "deck.pptx",
        parts: parts.map((name) => ({ name, status: "pending" })),
      }) + stop("tool_use"),
    ],
    [
      toolBlock("create_document", { path: "deck.pptx", content }) +
        stop("tool_use"),
    ],
    [textBlock("Your deck is ready.") + stop("end_turn")],
    [textBlock("Shortened.") + stop("end_turn")],
  ]);
  using cli = startTerminal(model.config().baseUrl!, workspace);
  await cli.see(READY);
  cli.type("make a deck\r");
  await cli.see("to deck.pptx?");
  await readQuestion();
  cli.type("1");
  await cli.see("Your deck is ready.");
  // Read back from the file that was made.
  await cli.see("3 found in deck.pptx");
  await cli.see(READY);
  cli.type("#2 shorter\r");
  await cli.see("Shortened.");
  const sent = JSON.stringify(model.requests[3].messages.at(-1));
  expect(sent).toContain("#2 shorter");
  expect(sent).toContain('#2 is \\"Revenue\\"');
});
