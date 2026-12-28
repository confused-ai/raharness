import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  buildContext,
  newConversation,
  withSummary,
} from "../src/agent/history";
import { Session } from "../src/cli/session";
import { SessionStore } from "../src/storage/session-store";
import type { Conversation } from "../src/types";
import { enterWorkspace } from "./support";

const thinking = {
  type: "thinking" as const,
  thinking: "",
  providerMetadata: { anthropic: { signature: "S" } },
};
const conversation: Conversation = {
  ...newConversation(),
  messages: [
    { role: "user", content: "hello\n\u001b[31mthere" },
    { role: "assistant", content: [thinking, { type: "text", text: "hi" }] },
  ],
  usage: {
    inputTokens: 1,
    outputTokens: 2,
    cacheReadTokens: 3,
    cacheWriteTokens: 4,
  },
};

const file = (id: string, folder = "h") =>
  `${folder}/sessions/raharness-${id}.jsonl`;
const withMessage = (to: Conversation, content: string): Conversation => ({
  ...to,
  messages: [...to.messages, { role: "user", content }],
});

beforeEach(async () => void (await enterWorkspace()));

test("saves each step and loads everything back in a new process", () => {
  const store = new SessionStore("h");
  store.save("a", "/w", conversation);
  const longer = withSummary(
    {
      ...conversation,
      messages: [...conversation.messages, { role: "user", content: "more" }],
    },
    2,
    "SUM",
  );
  store.save("a", "/w", longer);
  store.close();

  const reopened = new SessionStore("h");
  expect(reopened.load("a")).toEqual(longer);
  expect(reopened.list("/w")).toMatchObject([
    { id: "a", title: "hello [31mthere", messageCount: 3 },
  ]);
  expect(reopened.list("/other")).toEqual([]);
  reopened.close();
});

test("does not send saved thinking back after a restart", () => {
  const store = new SessionStore("h");
  store.save("a", "/w", conversation);
  const loaded = store.load("a");
  store.close();
  expect(loaded.messages).toEqual(conversation.messages);
  const context = buildContext(loaded, {
    maxHistoryChars: 10_000,
    maxHistoryMessages: 100,
  });
  expect(JSON.stringify(context.messages)).not.toContain("thinking");
});

test("refuses to mix two processes' messages in one conversation", () => {
  const first = new SessionStore("h");
  first.save("a", "/w", conversation);
  const second = new SessionStore("h");
  const copy = second.load("a");
  const add = (text: string): Conversation => ({
    ...copy,
    messages: [...copy.messages, { role: "user", content: text }],
  });
  first.save("a", "/w", add("from first"));
  expect(() => second.save("a", "/w", add("from second"))).toThrow(
    "Another process",
  );
  expect(first.load("a").messages.at(-1)?.content).toBe("from first");

  // A deleted conversation must not come back with only its latest messages.
  const open = second.load("a");
  first.delete("a");
  expect(() =>
    second.save("a", "/w", {
      ...open,
      messages: [...open.messages, { role: "user", content: "late" }],
    }),
  ).toThrow("Another process");
  expect(first.list("/w")).toEqual([]);
  first.close();
  second.close();
});

test("only the owner can read the saved conversations", async () => {
  const store = new SessionStore("private");
  store.save("a", "/w", conversation);
  store.close();
  const mode = async (path: string) => (await stat(path)).mode & 0o777;
  expect(await mode("private")).toBe(0o700);
  expect(await mode("private/raharness-index.db")).toBe(0o600);
  expect(await mode(file("a", "private"))).toBe(0o600);
});

test("deletes only conversations that were not used for the given days", async () => {
  const store = new SessionStore("h");
  store.save("old", "/w", conversation);
  store.save("new", "/w", conversation);
  const db = new Database("h/raharness-index.db");
  db.query("UPDATE sessions SET updated_at = ? WHERE id = 'old'").run(
    Date.now() - 31 * 24 * 60 * 60 * 1_000,
  );
  db.close();
  store.deleteOlderThan(30);
  expect(store.list("/w").map(({ id }) => id)).toEqual(["new"]);
  expect(await readdir("h/sessions")).toEqual(["raharness-new.jsonl"]);
  store.close();
});

test("only appends to a transcript, one JSON object per line", async () => {
  const store = new SessionStore("h");
  store.save("a", "/w", conversation);
  const before = await Bun.file(file("a")).text();
  store.save("a", "/w", withMessage(conversation, "more\u2028\nlines"));
  store.close();
  const after = await Bun.file(file("a")).text();
  expect(after.startsWith(before)).toBe(true);
  const types = after
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line).type);
  expect(types).toEqual([
    "session",
    "message",
    "message",
    "checkpoint",
    "message",
    "checkpoint",
  ]);
});

test("a save that was cut off anywhere is dropped, and the next one is clean", async () => {
  const store = new SessionStore("h");
  store.save("a", "/w", conversation);
  const complete = Buffer.from(await Bun.file(file("a")).arrayBuffer());
  store.save("a", "/w", withMessage(conversation, "lost 😀"));
  store.close();
  const longer = Buffer.from(await Bun.file(file("a")).arrayBuffer());
  for (let end = complete.length + 1; end < longer.length; end += 7) {
    await Bun.write(file("a", `cut-${end}`), longer.subarray(0, end));
    const reopened = new SessionStore(`cut-${end}`);
    expect(reopened.list("/w")[0].messageCount).toBe(2);
    const loaded = reopened.load("a");
    expect(loaded.messages).toEqual(conversation.messages);
    reopened.save("a", "/w", withMessage(loaded, "next"));
    expect(reopened.load("a").messages.at(-1)?.content).toBe("next");
    expect(reopened.load("a").messages).toHaveLength(3);
    reopened.close();
  }
});

test("reports damage in the middle and leaves the file as it is", async () => {
  const store = new SessionStore("h");
  store.save("a", "/w", conversation);
  store.save("a", "/w", withMessage(conversation, "more"));
  store.close();
  const damaged = (await Bun.file(file("a")).text()).replace(
    '"role":"user"',
    '"role":',
  );
  await Bun.write(file("a"), damaged);
  const reopened = new SessionStore("h");
  expect(() => reopened.load("a")).toThrow("damaged at line 2");
  reopened.close();
  expect(await Bun.file(file("a")).text()).toBe(damaged);
});

test("rebuilds the index from the transcripts", async () => {
  const store = new SessionStore("h");
  store.save("a", "/w", conversation);
  store.save("b", "/w", conversation);
  const listed = store.list("/w").sort((x, y) => x.id.localeCompare(y.id));
  store.close();
  for (const name of await readdir("h"))
    if (name.startsWith("raharness-index")) await rm(`h/${name}`);
  let reopened = new SessionStore("h");
  expect(reopened.list("/w").sort((x, y) => x.id.localeCompare(y.id))).toEqual(
    listed,
  );
  reopened.close();
  await rm(file("a"));
  reopened = new SessionStore("h");
  expect(reopened.list("/w").map(({ id }) => id)).toEqual(["b"]);
  reopened.close();
});

test("several processes can save at the same time", async () => {
  new SessionStore("h").close();
  const script = `
    import { SessionStore } from ${JSON.stringify(join(import.meta.dir, "../src/storage/session-store.ts"))};
    const store = new SessionStore("h");
    const messages = [];
    for (let i = 0; i < 40; i++) {
      messages.push({ role: "user", content: "x".repeat(2000) });
      store.save(process.argv.at(-1), "/w", { messages, summarizedCount: 0, thinkingFrom: 0,
        usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } });
    }`;
  await Bun.write("writer.ts", script);
  const writers = ["a", "b", "c", "d"].map((id) =>
    Bun.spawn([process.execPath, "writer.ts", id], { stderr: "inherit" }),
  );
  expect(await Promise.all(writers.map(({ exited }) => exited))).toEqual([
    0, 0, 0, 0,
  ]);
  const store = new SessionStore("h");
  for (const { id, messageCount } of store.list("/w")) {
    expect(messageCount).toBe(40);
    expect(store.load(id).messages).toHaveLength(40);
  }
  expect(store.list("/w")).toHaveLength(4);
  store.close();
});

test("moves conversations from the old single file, once, without changing it", async () => {
  await mkdir("h");
  const old = new Database("h/raharness.db");
  old.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, workspace TEXT, title TEXT, updated_at INTEGER,
      summary TEXT, summarized_count INTEGER, input_tokens INTEGER, output_tokens INTEGER,
      cache_read_tokens INTEGER, cache_write_tokens INTEGER);
    CREATE TABLE messages (session_id TEXT, position INTEGER, role TEXT, content TEXT);
    INSERT INTO sessions VALUES ('a', '/w', 'hello', 1000, 'SUM', 1, 1, 2, 3, 4);`);
  conversation.messages.forEach(({ role, content }, index) =>
    old
      .query("INSERT INTO messages VALUES ('a', ?, ?, ?)")
      .run(index, role, JSON.stringify(content)),
  );
  old.close();
  const before = await Bun.file("h/raharness.db").bytes();

  const store = new SessionStore("h");
  expect(store.notice).toContain("Moved 1 saved conversation ");
  expect(store.load("a")).toEqual({
    ...conversation,
    summary: "SUM",
    summarizedCount: 1,
    thinkingFrom: 2,
  });
  expect(store.list("/w")[0].updatedAt).toBe(1000);
  store.delete("a");
  store.close();
  const again = new SessionStore("h");
  expect(again.notice).toBeUndefined();
  expect(again.list("/w")).toEqual([]);
  again.close();
  expect(await Bun.file("h/raharness.db").bytes()).toEqual(before);
});

test("notes the git branch, also in a subfolder and a worktree", async () => {
  await Bun.write("repo/.git/HEAD", "ref: refs/heads/feature/a\n");
  await Bun.write(
    "repo/.git/worktrees/w/HEAD",
    "ref: refs/heads/b\u001b[31m\n",
  );
  await Bun.write(
    "tree/.git",
    `gitdir: ${process.cwd()}/repo/.git/worktrees/w\n`,
  );
  await mkdir("repo/sub");
  const store = new SessionStore("h");
  const branchOf = (folder: string) => {
    const workspace = join(process.cwd(), folder);
    store.save(folder, workspace, conversation);
    return store.list(workspace)[0].branch;
  };
  expect(branchOf("repo")).toBe("feature/a");
  store.save("sub", join(process.cwd(), "repo/sub"), conversation);
  expect(store.list(join(process.cwd(), "repo/sub"))[0].branch).toBe(
    "feature/a",
  );
  expect(branchOf("tree")).toBe("b [31m");
  store.close();
});

test("/sessions shows the latest 20 unless asked for all", () => {
  const store = new SessionStore("h");
  for (let index = 0; index < 23; index++)
    store.save(`s${index}`, process.cwd(), conversation);
  const session = new Session(store, () => undefined);
  const latest = session.command("/sessions")!.split("\n");
  expect(latest).toHaveLength(22);
  expect(latest[20]).toContain("3 older");
  expect(latest[21]).toContain("Type a number");
  expect(session.command("/sessions all")!.split("\n")).toHaveLength(24);
  expect(session.command("/resume 23")).toContain("Resumed");
  store.close();
});

test("a number right after /sessions opens that conversation", () => {
  const store = new SessionStore("h");
  for (const id of ["a", "b"]) store.save(id, process.cwd(), conversation);
  const session = new Session(store, () => undefined);
  expect(session.command("1")).toBeUndefined();

  session.command("/sessions");
  expect(session.command("9")).toContain("No conversation with that number");
  expect(session.command("2")).toContain("Resumed");
  expect(session.conversation.messages).toEqual(conversation.messages);
  // Now it is a message again.
  expect(session.command("2")).toBeUndefined();

  session.command("/sessions");
  expect(session.command("hello")).toBeUndefined();
  expect(session.command("1")).toBeUndefined();
  store.close();
});

/** Two harnesses that opened the same conversation; the second one sees `warnings`. */
function openTwice() {
  const stores = [new SessionStore("h"), new SessionStore("h")];
  stores[0].save("a", process.cwd(), conversation);
  const warnings: string[] = [];
  const [first, second] = stores.map(
    (store) => new Session(store, (message) => warnings.push(message)),
  );
  for (const session of [first, second])
    expect(session.command("/resume 1")).toContain("Resumed");
  const close = () => stores.forEach((store) => store.close());
  return { stores, first, second, warnings, close };
}

const savedTexts = (store: SessionStore) =>
  store
    .list(process.cwd())
    .map(({ id }) => store.load(id).messages.at(-1)?.content)
    .sort();

test("a conversation continued in two harnesses becomes two", () => {
  const { stores, first, second, warnings, close } = openTwice();
  first.update(withMessage(first.conversation, "from first"));
  second.update(withMessage(second.conversation, "from second"));
  second.update(withMessage(second.conversation, "more from second"));
  expect(warnings).toEqual([expect.stringContaining("separate copy")]);
  expect(savedTexts(stores[0])).toEqual(["from first", "more from second"]);
  close();
});

test("the copy can start while a tool runs", () => {
  const { stores, first, second, warnings, close } = openTwice();
  const asked = withMessage(second.conversation, "do it");
  const calling: Conversation = {
    ...asked,
    messages: [
      ...asked.messages,
      {
        role: "assistant",
        content: ["x", "y"].map((id) => ({
          type: "tool_use" as const,
          id,
          name: "t",
          input: {},
        })),
      },
    ],
  };
  second.journal.stepStarted(calling);
  // The first one opens it after that, so it is the first one that keeps it.
  first.command("/resume 1");
  first.update(withMessage(first.conversation, "from first"));
  for (const id of ["x", "y"])
    second.journal.toolFinished({
      type: "tool_result",
      tool_use_id: id,
      content: `did ${id}`,
    });
  expect(warnings).toEqual([expect.stringContaining("separate copy")]);
  // As after a crash: only the journal was written.
  const reopened = new SessionStore("h");
  const texts = JSON.stringify(savedTexts(reopened));
  expect(texts).toContain("from first");
  expect(texts).toContain("did x");
  expect(texts).toContain("did y");
  reopened.close();
  close();
});

test("a conversation deleted in another harness is not saved again", () => {
  const { stores, first, second, warnings, close } = openTwice();
  expect(first.command("/delete 1")).toContain("Deleted");
  second.update(withMessage(second.conversation, "late"));
  expect(warnings).toEqual([expect.stringContaining("memory only")]);
  expect(savedTexts(stores[0])).toEqual([]);
  close();
});
