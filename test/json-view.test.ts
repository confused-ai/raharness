import { expect, setDefaultTimeout, test } from "bun:test";
import {
  answer,
  call,
  cliEnv,
  enterWorkspace,
  mainFile,
  startModel,
} from "./support";

setDefaultTimeout(20_000);

type Event = { type: string } & Record<string, any>;

/**
 * Runs the CLI for a program that sends these messages, and then answers what it
 * is asked. Fails if anything else than JSON is printed.
 */
async function run(url: string, messages: string[], answers: string[] = []) {
  const cli = Bun.spawn([process.execPath, mainFile, "--json"], {
    cwd: process.cwd(),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: cliEnv(url, process.cwd()),
  });
  const send = (line: string) => {
    cli.stdin.write(`${line}\n`);
    cli.stdin.flush();
  };
  const events: Event[] = [];
  const waiting = [...messages];
  let rest = "";
  const next = () => {
    const message = waiting.shift();
    if (message === undefined) cli.stdin.end();
    else send(message);
  };
  for await (const chunk of cli.stdout.pipeThrough(new TextDecoderStream())) {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      const event = JSON.parse(line) as Event;
      events.push(event);
      if (event.type === "ready" || event.type === "done") next();
      if (event.type === "approval" || event.type === "question") {
        const reply = answers.shift();
        if (reply === undefined) cli.stdin.end();
        else send(reply);
      }
    }
  }
  expect(rest).toBe("");
  const of = (type: string) => events.filter((event) => event.type === type);
  return { events, of, exitCode: await cli.exited };
}

test("a program gets every event as a line of JSON", async () => {
  await enterWorkspace();
  using model = startModel([
    call("calculate", { expression: "6*7" }, 5),
    answer("It is 42.\nReally.", 7),
    answer("Bye."),
  ]);
  const { events, of, exitCode } = await run(model.url, [
    '{"text":"what is\\n6*7?"}',
    "and now?",
    "/help",
  ]);
  expect(exitCode).toBe(0);
  expect(events[0]).toMatchObject({ type: "ready", mode: "manual" });
  expect(JSON.stringify(model.requests[0])).toContain("what is\\n6*7?");
  const [started] = of("tool_started");
  expect(started).toMatchObject({
    tool: "calculate",
    input: { expression: "6*7" },
  });
  expect(of("tool_ended")[0]).toMatchObject({
    id: started!.id,
    failed: false,
    output: "42",
  });
  const [first, second] = of("result");
  expect(first).toMatchObject({
    text: "It is 42.\nReally.",
    stop_reason: "end_turn",
    usage: { input_tokens: 12 },
  });
  expect(first!.conversation).toBeString();
  expect(second!.text).toBe("Bye.");
  expect(of("text").map(({ text }) => text)).toContain("Bye.");
  // One for each message, also for a command.
  expect(of("done").map(({ ok }) => ok)).toEqual([true, true, true]);
});

test("a program can approve a call, or say what to do instead", async () => {
  await enterWorkspace();
  const write = (path: string) => call("write_file", { path, content: "x" });
  using model = startModel([
    write("a.txt"),
    write("b.txt"),
    write("c.txt"),
    answer("Done."),
  ]);
  const { of } = await run(
    model.url,
    ["go"],
    ['{"approve":true}', '{"approve":false,"feedback":"Use d.txt."}'],
  );
  expect(of("approval")).toHaveLength(3);
  expect(of("approval")[0]).toMatchObject({
    tool: "write_file",
    input: { path: "a.txt" },
  });
  expect(await Bun.file("a.txt").exists()).toBe(true);
  expect(await Bun.file("b.txt").exists()).toBe(false);
  expect(JSON.stringify(model.requests[2])).toContain("Use d.txt.");
  // Nobody was there any more to answer.
  expect(await Bun.file("c.txt").exists()).toBe(false);
});

test("a message that failed is not ok, and neither is the exit code", async () => {
  await enterWorkspace();
  using model = startModel([]);
  const { of, exitCode } = await run(model.url, ["go"]);
  expect(of("result")).toHaveLength(0);
  expect(of("problem")[0]!.text).toContain("Request failed");
  expect(of("done")).toEqual([{ type: "done", ok: false }]);
  expect(exitCode).toBe(1);
});

test("secrets that tools meet are not printed", async () => {
  await enterWorkspace();
  const secret = `sk-${"ant"}-${"a1B2".repeat(10)}`;
  await Bun.write("notes.txt", secret);
  using model = startModel([
    call("read_file", { path: "notes.txt" }),
    answer("Read."),
  ]);
  const { events, of } = await run(model.url, ["go"], ["y"]);
  expect(of("tool_ended")[0]!.failed).toBe(false);
  expect(JSON.stringify(events)).not.toContain(secret);
});
