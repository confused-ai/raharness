import { beforeEach, expect, test } from "bun:test";
import { newConversation } from "../src/agent/history";
import { withoutNotes } from "../src/agent/notes";
import { compact, compactRequest } from "../src/cli/compact";
import { replyTo } from "../src/cli/reply";
import { Session } from "../src/cli/session";
import { SessionStore } from "../src/storage/session-store";
import type { Conversation, Message } from "../src/types";
import {
  answer,
  enterWorkspace,
  lastMessage,
  startCli,
  startModel,
  startTestWork,
} from "./support";

let workspace: string;
beforeEach(async () => {
  workspace = await enterWorkspace();
});

const talk = (...texts: string[]): Conversation => ({
  ...newConversation(),
  messages: texts.map((text, index): Message =>
    index % 2 === 0
      ? { role: "user", content: text }
      : { role: "assistant", content: [{ type: "text", text }] },
  ),
});
const texts = ({ messages }: Conversation) =>
  messages.map(({ content }) =>
    typeof content === "string" ? content : (content[0] as any).text,
  );
const quiet = (text: string) => expect(text).toBe("");
const openSession = (store = new SessionStore("h")) => ({
  store,
  session: new Session(store, quiet),
});
const LONG = "a long answer ".repeat(500);

test("knows /compact and what should be kept", () => {
  expect(compactRequest("/compact")).toBe("");
  expect(compactRequest("/Compact  the API\nand names ")).toBe(
    "the API\nand names",
  );
  expect(compactRequest("/compacted")).toBeUndefined();
  expect(compactRequest("please /compact")).toBeUndefined();
});

test("/compact replaces all with a summary that keeps what the user names", async () => {
  using model = startModel([
    answer("SUMMARY: port 8080", 50),
    answer("It is 8080.", 5),
  ]);
  using setup = startTestWork(model.url);
  const { session } = setup.work;
  session.update(talk("the first question", LONG, "second", LONG));
  await compact("the port numbers", setup.work);

  const [request] = model.requests;
  expect(lastMessage(request)).toContain("the port numbers");
  // The rest is what is sent anyway, so the provider's cache is used.
  expect(JSON.stringify(request.messages[0])).toContain("the first question");
  expect(request.tools!.length).toBeGreaterThan(5);
  expect(session.conversation).toMatchObject({
    summary: "SUMMARY: port 8080",
    summarizedCount: 4,
  });
  expect(session.conversation.messages).toHaveLength(4);
  expect(session.conversation.usage.inputTokens).toBe(50);
  expect(setup.notes.at(-1)).toMatch(/^Summarized\. .* 1% .* instead of \d+%/);

  await replyTo("Which port?", setup.work);
  const next = JSON.stringify(model.requests[1].messages);
  expect(next).toContain("SUMMARY: port 8080");
  expect(next).toContain("Which port?");
  expect(next).not.toContain("a long answer");
});

test("/compact changes nothing if there is no use, or if it fails", async () => {
  using model = startModel([answer("much longer than it was ".repeat(20))]);
  using setup = startTestWork(model.url);
  const { session } = setup.work;
  await compact("", setup.work);
  expect(setup.notes).toEqual(["There is nothing to summarize yet."]);
  expect(model.requests).toHaveLength(0);

  const short = talk("hi", "hello");
  session.update(short);
  await compact("", setup.work);
  expect(setup.notes.at(-1)).toContain("stays as it is");
  expect(session.conversation.summary).toBeUndefined();

  // No reply is left, so the model answers with an error.
  session.update(talk("hi", LONG));
  await compact("", setup.work);
  expect(setup.notes.at(-1)).toContain("Could not summarize it, so the");
  expect(session.conversation.summary).toBeUndefined();

  session.update({ ...talk("hi", LONG), summary: "S", summarizedCount: 2 });
  await compact("", setup.work);
  expect(setup.notes.at(-1)).toBe("Everything is already summarized.");
});

test("/compact can be stopped", async () => {
  const stopper = new AbortController();
  using model = startModel(() => {
    stopper.abort();
    return [": wait\n\n", ...answer("too late")];
  });
  using setup = startTestWork(model.url, { signal: stopper.signal });
  const problems: string[] = [];
  setup.work.view.problem = (text) => void problems.push(text);
  setup.work.session.update(talk("hi", LONG));
  await compact("", setup.work);
  expect(problems).toEqual(["Stopped. The conversation stays as it is."]);
  expect(setup.work.session.conversation.summary).toBeUndefined();
});

test("/fork goes on in a copy, and the conversation itself stays", () => {
  const { store, session } = openSession();
  session.update(talk("Which cache?", "Redis."));
  const original = session.savedId!;
  expect(session.command("/fork")).toContain("in a copy");
  expect(session.savedId).not.toBe(original);
  expect(store.list(workspace).map(({ title }) => title)).toEqual([
    "Which cache? (copy)",
    "Which cache?",
  ]);

  session.update({
    ...session.conversation,
    messages: talk("Which cache?", "Redis.", "And Valkey?", "Same.").messages,
  });
  expect(texts(store.load(original))).toEqual(["Which cache?", "Redis."]);
  // The title stays when the index is made again from the files.
  store.close();
  const again = new SessionStore("h");
  expect(again.list(workspace)[0].title).toBe(
    "And Valkey? (from: Which cache?)",
  );
  expect(again.load(session.savedId!).copiedCount).toBe(2);
  // A search shows the same passage only once.
  const found = again.search(workspace, "redis", { id: "", end: 0 });
  expect(found).toHaveLength(1);
});

test("/fork n ends before that message", () => {
  const { store, session } = openSession();
  session.update(talk("one", "1", "two", "2", "three", "3"));
  expect(session.messageChoices()).toEqual([
    { value: "3", description: "before: three" },
    { value: "2", description: "before: two" },
    { value: "1", description: "before: one" },
  ]);
  for (const wrong of ["0", "4", "x"])
    expect(session.command(`/fork ${wrong}`)).toContain("from 1 to 3");
  expect(session.command("/fork 2")).toContain('before your message "two"');
  expect(texts(session.conversation)).toEqual(["one", "1"]);
  expect(session.note).toContain("Files may have changed");
  expect(withoutNotes(`next\n\n${session.note}`)).toBe("next");
  expect(session.command("/resume")).toContain("(6 messages)");

  // Before the first message there is nothing to copy, nor to save.
  expect(session.command("/fork 1")).toContain('"one"');
  expect(session.conversation.messages).toEqual([]);
  expect(session.note).toBeUndefined();
  expect(store.list(workspace)).toHaveLength(2);
  expect(session.command("/fork")).toBe("There is nothing to copy yet.");
});

test("a copy only has a summary of what is in it", () => {
  const { session } = openSession();
  const conversation = talk("one", "1", "two", "2", "three", "3");
  const withSummary = (summary: string, summarizedCount: number) =>
    session.update({ ...conversation, summary, summarizedCount });
  withSummary("only one", 2);
  const point = { ts: Date.now(), typedCount: 0 };
  session.addUndoPoint({ ...point, messageCount: 2, summarizedCount: 0 });
  session.addUndoPoint({
    ...point,
    messageCount: 4,
    summary: "only one",
    summarizedCount: 2,
  });
  withSummary("all", 6);

  session.command("/fork 3");
  expect(session.conversation).toMatchObject({
    summary: "only one",
    summarizedCount: 2,
  });
  // The points before it are still there, also after a restart.
  expect(session.lastUndoPoint?.messageCount).toBe(2);
  const { session: later } = openSession();
  later.command("/resume");
  expect(later.lastUndoPoint?.messageCount).toBe(2);
  expect(later.conversation.summary).toBe("only one");

  session.command("/fork 1");
  expect(session.conversation.summary).toBeUndefined();
  expect(session.conversation.summarizedCount).toBe(0);
});

test("without a store nothing is copied, as the original would be lost", () => {
  const session = new Session(undefined, quiet);
  session.update(talk("one", "1"));
  expect(session.command("/fork 1")).toContain("not saved");
  expect(texts(session.conversation)).toEqual(["one", "1"]);
});

test("both commands work in the CLI", async () => {
  using model = startModel([
    answer(`First. ${LONG}`),
    answer("Second."),
    answer("SHORT"),
    answer("Third."),
  ]);
  const { cli, output } = startCli(model.url, workspace, [
    "red",
    "/fork 1",
    "/resume",
    "green",
    "/fork 2",
    "/compact the colours",
    "blue",
    "/sessions",
    "/exit",
  ]);
  const shown = await output;
  await cli.exited;
  expect(shown).toContain('ends before your message "red"');
  expect(shown).toContain('ends before your message "green"');
  expect(shown).toContain("Summarized. The conversation now fills");
  expect(shown).toContain("blue (from: red)");
  const [, second, third, fourth] = model.requests;
  expect(lastMessage(second)).toContain("green");
  expect(lastMessage(third)).toContain("the colours");
  expect(JSON.stringify(third.messages)).not.toContain("green");
  expect(JSON.stringify(fourth.messages)).toContain("SHORT");
  expect(lastMessage(fourth)).toContain("Files may have changed");
});
