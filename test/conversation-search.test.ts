import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { newConversation, withSummary } from "../src/agent/history";
import { Session } from "../src/cli/session";
import { SessionStore } from "../src/storage/session-store";
import { searchConversationsTool } from "../src/tools/search-conversations";
import type { Conversation, Message } from "../src/types";
import { enterWorkspace } from "./support";

let workspace: string;
let store: SessionStore;
beforeEach(async () => {
  workspace = await enterWorkspace();
  store = new SessionStore("h");
});

/** A conversation in which the user and the assistant take turns. */
const talk = (...texts: string[]): Conversation => ({
  ...newConversation(),
  messages: texts.map((text, index): Message =>
    index % 2 === 0
      ? { role: "user", content: text }
      : { role: "assistant", content: [{ type: "text", text }] },
  ),
});
const none = { id: "", end: 0 };
const ids = (text: string, current = none, folder = workspace) =>
  store.search(folder, text, current).map(({ id }) => id);
const newSession = () => new Session(store, (text) => expect(text).toBe(""));

test("finds what was written in this folder, the best match first", () => {
  store.save("a", workspace, talk("Which cache?", "We chose Redis for it."));
  store.save(
    "b",
    workspace,
    talk("Redis, redis", "Redis runs. The cache is Redis."),
  );
  store.save("c", workspace, talk("Paint it blue", "Done."));
  store.save("d", "/elsewhere", talk("Redis here too", "Yes."));
  expect(ids("redis cache")).toEqual(["b"]);
  expect(ids("redis").sort()).toEqual(["a", "b"]);
  expect(ids("redis", none, "/elsewhere")).toEqual(["d"]);
  // Other forms of a word, its beginning, and accents make no difference.
  store.save("e", workspace, talk("Formatting the résumé", "ok"));
  for (const text of ["formatted", "RESUME", "resum"])
    expect(ids(text)).toEqual(["e"]);
  // Not all words are in one message: then some are enough.
  expect(ids("what did we decide on blue")).toContain("c");
  expect(ids("nowhere")).toEqual([]);
});

test("nothing that is typed is part of the query language", () => {
  store.save("a", workspace, talk('Set NEAR "x" in src/my_file.ts', "ok"));
  for (const text of ["src/my_file.ts", '"x" in', "NEAR", "my_file"])
    expect(ids(text)).toEqual(["a"]);
  for (const text of ["", '"', "* ( ) :", "a OR", "text:ok*", "NOT ^b", "-"])
    expect(() => ids(text)).not.toThrow();
});

test("only what was written counts, not tool results and notes", () => {
  store.save("a", workspace, {
    ...newConversation(),
    messages: [
      {
        role: "user",
        content: 'do it\n\n<skill name="pdf">\nzebra\n</skill>',
      },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "zebra" },
          {
            type: "tool_use",
            id: "1",
            name: "read_file",
            input: { a: "zebra" },
          },
        ],
      },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "1", content: "zebra" }],
      },
    ],
  });
  expect(ids("zebra")).toEqual([]);
  expect(ids("do it")).toEqual(["a"]);
});

test("a search sees later messages, and not those that were undone", () => {
  store.save("a", workspace, talk("one", "two"));
  expect(ids("walrus")).toEqual([]);
  store.save("a", workspace, talk("one", "two", "walrus", "four"));
  expect(ids("walrus")).toEqual(["a"]);
  store.save("a", workspace, talk("one", "two"));
  expect(ids("walrus")).toEqual([]);
  expect(ids("two")).toEqual(["a"]);
});

test("what is deleted leaves nothing in the search", async () => {
  store.save("a", workspace, talk("my walrus", "ok"));
  store.save("b", workspace, talk("other", "ok"));
  store.save("c", workspace, talk("a third walrus", "ok"));
  expect(ids("walrus")).toHaveLength(2);
  store.delete("a");
  store.close();
  // Deleted by hand.
  await rm("h/sessions/raharness-c.jsonl");
  store = new SessionStore("h");
  store.close();
  const index = new Database("h/raharness-index.db", { readonly: true });
  expect(index.query("SELECT text FROM message_text").values()).toEqual([
    ["other"],
    ["ok"],
  ]);
  index.close();
  expect(await Bun.file("h/raharness-index.db").text()).not.toContain("walrus");
  store = new SessionStore("h");
});

test("a damaged transcript does not stop the search", async () => {
  store.save("a", workspace, talk("walrus", "ok"));
  store.save("b", workspace, talk("walrus", "ok"));
  const file = "h/sessions/raharness-b.jsonl";
  const text = await Bun.file(file).text();
  await Bun.write(file, text.replace('"type":"message"', '"type":"massage"'));
  expect(ids("walrus")).toEqual(["a"]);
});

test("/search lists conversations, and a number opens one", () => {
  store.save("a", workspace, talk("Which cache?", "We chose Redis."));
  store.save("b", workspace, talk("Paint it blue", "Done."));
  const session = newSession();
  expect(session.command("/search")).toContain("/search login");
  expect(session.command("/search nothing at all")).toContain(
    "No conversation",
  );
  const listed = session.command("/search we chose redis");
  expect(listed).toContain("1. Which cache?");
  expect(listed).toContain("Assistant: We chose Redis.");
  expect(listed).not.toContain("blue");
  expect(session.command("1")).toContain("Resumed: Which cache?");
  expect(session.conversation.messages).toHaveLength(2);
  expect(session.command("/searching for it")).toBeUndefined();
});

test("the agent finds earlier work, and can read on", async () => {
  const id = "0123abcd-0000-4000-8000-000000000000";
  const long = "very ".repeat(1_000);
  store.save(
    id,
    workspace,
    talk("Which cache?", "We chose Redis.", "Why?", long, "Thanks", "Welcome"),
  );
  const tool = searchConversationsTool(() => newSession());
  const run = (input: object) => tool.run(input, { timeoutMs: 1_000 });

  expect(tool.readOnly).toBe(true);
  expect(await tool.approvalReason({ query: "redis" })).toBeUndefined();
  const found = await run({ query: "redis" });
  expect(found).toContain('0123abcd: "Which cache?"');
  expect(found).toContain("- message 2, assistant: We chose Redis.");
  const page = await run({ conversation: "0123abcd", from: 3 });
  expect(page).toContain("message 3, user:\nWhy?");
  expect(page).toContain("[cut]");
  expect(page).toContain("Welcome");
  expect(page).not.toContain("Redis");
  expect(page).toContain("That is the end.");

  expect(await run({ query: "nowhere" })).toContain("No matches");
  expect(run({ conversation: "ffff" })).rejects.toThrow("no conversation");
  expect(run({})).rejects.toThrow("Give a query");
  const without = searchConversationsTool(() => undefined);
  expect(without.run({ query: "a" }, { timeoutMs: 1 })).rejects.toThrow(
    "not available",
  );
});

test("a long conversation is read in pages", async () => {
  const texts = Array.from(
    { length: 20 },
    (_, n) => `n${n}. ${"x".repeat(1_500)}`,
  );
  store.save("abc", workspace, talk(...texts));
  const tool = searchConversationsTool(() => newSession());
  let from = 1;
  let pages = 0;
  let all = "";
  while (from) {
    const page = await tool.run(
      { conversation: "abc", from },
      { timeoutMs: 1_000 },
    );
    expect(page.length).toBeLessThan(9_000);
    all += page;
    pages++;
    from = Number(/goes on from message (\d+)/.exec(page)?.[1] ?? 0);
  }
  expect(pages).toBe(4);
  for (const text of texts) expect(all.split(text)).toHaveLength(2);
});

test("of the current conversation, only the summarized part is found", () => {
  const session = newSession();
  const conversation = talk("walrus one", "ok", "walrus two", "ok");
  session.update(conversation);
  expect(session.search("walrus")).toEqual([]);
  session.update(withSummary(conversation, 2, "SUM"));
  expect(session.search("walrus")[0].passages).toMatchObject([
    { position: 0, text: "walrus one" },
  ]);
});
