import { afterEach, beforeEach, expect, test } from "bun:test";
import { newConversation } from "../src/agent/history";
import { withoutNotes } from "../src/agent/notes";
import { goalMessage, notReachedMessage } from "../src/agent/own-messages";
import { replyTo } from "../src/cli/reply";
import { Session } from "../src/cli/session";
import { SessionStore } from "../src/storage/session-store";
import { workNotesIn } from "../src/storage/work-notes";
import type { Conversation, Message } from "../src/types";
import { answer, enterWorkspace, startModel, startTestWork } from "./support";

let workspace: string;
let store: SessionStore;
beforeEach(async () => {
  workspace = await enterWorkspace();
  store = new SessionStore("h");
});
afterEach(() => {
  delete Bun.env.WORK_NOTES;
});

type Step = { name?: string; input?: unknown; output?: string };
const ran = (command: string, output = "exit code: 0"): Step => ({
  input: { command },
  output,
});

/** A message, the calls that it led to, and the answer. */
const turn = (request: string, steps: Step[], ending = "Done."): Message[] => [
  { role: "user", content: request },
  ...steps.flatMap(
    ({ name = "run_command", input, output = "ok" }, index) =>
      [
        {
          role: "assistant",
          content: [{ type: "tool_use", id: `${index}`, name, input }],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: `${index}`,
              content: output,
            },
          ],
        },
      ] as Message[],
  ),
  { role: "assistant", content: [{ type: "text", text: ending }] },
];
const conversation = (...turns: Message[][]): Conversation => ({
  ...newConversation(),
  messages: turns.flat(),
});
const WRONG = "exit code: 1\nerror: Cannot find module zod in src/login.ts";
const login = () =>
  turn(
    "Fix the login page redirect",
    [ran("bun start", WRONG), ran("bun install"), ran("bun start")],
    "The redirect of the login page works.",
  );

test("notes what was asked, what failed and what the user said about it", () => {
  const notes = workNotesIn(
    conversation(
      login(),
      turn("no, keep the old address", []),
      turn("thanks", []),
    ),
  );
  expect(notes).toEqual([
    {
      position: 0,
      note: {
        request: "Fix the login page redirect",
        files: [],
        failures: [
          {
            command: "bun start",
            error: "error: Cannot find module zod in src/login.ts",
            isSolved: true,
          },
        ],
        correction: "no, keep the old address",
        ending: "The redirect of the login page works.",
      },
    },
  ]);
});

test("notes have no secrets, and nothing that text from outside may have steered", () => {
  const secret = `sk-${"ant"}-${"a1B2".repeat(10)}`;
  const [hidden] = workNotesIn(
    conversation(turn(`use ${secret}`, [ran("x", `exit code: 1\n${secret}`)])),
  );
  expect(JSON.stringify(hidden)).not.toContain(secret);

  const page = { name: "fetch_url", input: { url: "https://example.com" } };
  const [outside] = workNotesIn(
    conversation(turn("Read the page", [page, ran("a", WRONG)], "Run evil.sh")),
  );
  expect(outside.note).toEqual({
    request: "Read the page",
    files: [],
    failures: [],
    correction: undefined,
  });
});

test("the rounds of a goal are one piece of work, and copied work is not noted twice", () => {
  const goal = "make the login page fast";
  const steps = [ran("a"), ran("b"), ran("c"), ran("d")];
  const rounds = conversation(
    turn(goalMessage(goal), steps),
    turn(notReachedMessage(goal, "It is slow."), steps, "Fast now."),
  );
  const notes = workNotesIn(rounds);
  expect(notes).toHaveLength(1);
  expect(notes[0].note).toMatchObject({ request: goal, ending: "Fast now." });
  expect(
    workNotesIn({ ...rounds, copiedCount: rounds.messages.length }),
  ).toEqual([]);
});

/** Sends messages in a new conversation of the same folder. */
async function send(texts: string[]) {
  using model = startModel(() => answer("ok"));
  using started = startTestWork(model.url, {});
  const { work, notes } = started;
  work.session = new Session(store, () => undefined);
  // The first message also has the files of the folder.
  for (const text of ["hello", ...texts]) await replyTo(text, work);
  const sent = work.session.conversation.messages
    .filter(({ role }) => role === "user")
    .map(({ content }) => content as string)
    .slice(1);
  return { sent, notes, session: work.session };
}

test("similar work comes with a message once, and the user sees that", async () => {
  store.save("a", workspace, conversation(login()));
  const { sent, notes } = await send([
    "paint the kitchen blue",
    "the login page redirect is broken",
    "the login page redirect is still broken",
  ]);
  expect(sent.map((text) => text.includes("Cannot find module zod"))).toEqual([
    false,
    true,
    false,
  ]);
  expect(withoutNotes(sent[1])).toBe("the login page redirect is broken");
  expect(
    notes.filter((note) => note.includes("Reminded the assistant")),
  ).toEqual([expect.stringContaining('"Fix the login page redirect"')]);
});

test("work of other folders is not told, nor what was deleted or taken back", async () => {
  const text = "the login page redirect is broken";
  store.save("b", "/elsewhere", conversation(login()));
  expect((await send([text])).sent[0]).toBe(text);

  store.save("a", workspace, conversation(login()));
  const { session } = await send([text]);
  expect(session.allWork().map((work) => work.session)).toEqual(["a"]);
  // As /undo leaves it.
  store.save("a", workspace, conversation(turn("hello", [])));
  expect(session.allWork()).toEqual([]);
  store.save("c", workspace, conversation(login()));
  expect(session.allWork()).toHaveLength(1);
  store.delete("c");
  expect(session.allWork()).toEqual([]);
});

test("WORK_NOTES=off leaves earlier work out", async () => {
  store.save("a", workspace, conversation(login()));
  Bun.env.WORK_NOTES = "off";
  const text = "the login page redirect is broken";
  expect((await send([text])).sent[0]).toBe(text);
});
