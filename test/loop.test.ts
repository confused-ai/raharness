import { expect, setDefaultTimeout, test } from "bun:test";
import { MessageLoop } from "../src/cli/loop";
import type { UserText } from "../src/cli/view";
import { answer, enterWorkspace, startCli, startModel } from "./support";

setDefaultTimeout(30_000);

const newLoop = () =>
  new MessageLoop((name) => ["/undo", "/loop", "/goal"].includes(name));

/** Like a view where the user types nothing. */
const silence = (signal?: AbortSignal): Promise<UserText | undefined> =>
  new Promise((resolve) =>
    signal?.addEventListener("abort", () => resolve(undefined), { once: true }),
  );

/** What the loop sends, or "nothing" if it is not due yet. */
async function nextOf(loop: MessageLoop): Promise<string> {
  const notes: string[] = [];
  const next = loop.next(silence, (note) => notes.push(note));
  const message = await Promise.race([next, Bun.sleep(100)]);
  return message ? `${notes.join()} -> ${message.text}` : "nothing";
}

test("sends the message at once, and again after the pause", async () => {
  const loop = newLoop();
  expect(loop.command("hello")).toBeUndefined();
  expect(loop.command("/loops 10m x")).toBeUndefined();
  expect(loop.command("/loop")).toStartWith("No loop is running.");
  expect(loop.command("/loop 10m check the\nbuild")).toContain("10m after");
  expect(await nextOf(loop)).toBe(
    "Loop, run 1: check the build -> check the\nbuild",
  );
  expect(loop.handled(false)).toBeUndefined();
  expect(await nextOf(loop)).toBe("nothing");
  expect(loop.command("/loop")).toStartWith("Every 10m, 1 run so far");
  expect(loop.command("/loop stop")).toBe("The loop has ended.");
  expect(loop.command("/loop stop")).toBe("No loop is running.");
});

test("a message that needs no reply does not run again at once", async () => {
  const loop = newLoop();
  loop.command("/loop 1h /some-skill");
  expect(await nextOf(loop)).toContain("run 1");
  // No turn, so nothing says that it was handled.
  expect(await nextOf(loop)).toBe("nothing");
});

test("messages of the user come first and do not end the loop", async () => {
  const loop = newLoop();
  loop.command("/loop 1m x");
  const typed: UserText = { text: "typed", attachments: [] };
  expect(
    await loop.next(
      async () => typed,
      () => undefined,
    ),
  ).toBe(typed);
  expect(loop.handled(true)).toBeUndefined();
  expect(await nextOf(loop)).toContain("run 1");
  expect(loop.handled(true)).toContain("because you stopped");
  expect(loop.command("/loop")).toStartWith("No loop is running.");
});

test("ends with the input", async () => {
  const loop = newLoop();
  loop.command("/loop 1m x");
  expect(
    await loop.next(
      async () => undefined,
      () => undefined,
    ),
  ).toBeUndefined();
});

test("refuses what makes no sense to repeat", () => {
  const loop = newLoop();
  for (const wrong of ["10m", "0m x", "25h x", "ten x", "5 x", "5s x"])
    expect(loop.command(`/loop ${wrong}`)).toStartWith("For example:");
  expect(loop.command("/loop 5m /undo")).toStartWith("/undo cannot");
  expect(loop.command("/loop 5m /loop 1m x")).toStartWith("/loop cannot");
  expect(loop.command("/loop 5m /goal x")).toStartWith("Sends this now");
  expect(loop.command("/loop 5m y")).toStartWith("This replaces");
});

test("works in the simple view, where the input stays open", async () => {
  const workspace = await enterWorkspace();
  const { promise: asked, resolve } = Promise.withResolvers<void>();
  using model = startModel(() => {
    resolve();
    return answer("The build is fine.");
  });
  const { cli, output } = startCli(model.url, workspace, [
    "/loop 5m check the build",
  ]);
  await asked;
  cli.stdin.write("/loop\n/exit\n");
  cli.stdin.flush();
  const shown = await output;
  expect(await cli.exited).toBe(0);
  expect(shown).toContain("Loop, run 1: check the build");
  expect(shown).toContain("The build is fine.");
  expect(shown).toContain("Every 5m, 1 run so far, next in about 5 min");
  expect(model.requests).toHaveLength(1);
});
