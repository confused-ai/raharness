import { expect, test } from "bun:test";
import { compactTurn } from "../src/agent/compaction";
import { newConversation } from "../src/agent/history";
import { IncompleteTurnError, runAgentTurn } from "../src/agent/turn";
import type { Message } from "../src/types";
import {
  answer,
  enterWorkspace,
  executeTool,
  PNG,
  startModel,
  stop,
  toolBlock,
} from "./support";

const read = (...paths: string[]): string[] => [
  paths.map((path, index) => toolBlock("read_file", { path }, index)).join("") +
    stop("tool_use"),
];
const imagesIn = (request: unknown): number =>
  JSON.stringify(request).split(PNG.toString("base64")).length - 1;

test("the agent sees the images that it reads, in the order of its calls", async () => {
  await enterWorkspace();
  await Bun.write("b.png", PNG);
  await Bun.write("shots/a.png", PNG);
  await Bun.write("note.txt", "a note");
  using model = startModel([
    read("shots/a.png", "note.txt", "b.png"),
    answer("Two images."),
  ]);
  const { conversation } = await runAgentTurn(
    model.config(),
    newConversation(),
    "look",
  );
  const sent = model.requests[1].messages.at(-1) as any;
  expect(imagesIn(sent)).toBe(2);
  // The results come first: providers want them right after the calls.
  expect(sent.content.map(({ type }: any) => type)).toEqual([
    "tool_result",
    "tool_result",
    "tool_result",
    "text",
    "image",
    "text",
    "image",
  ]);
  expect(sent.content[3].text).toBe("[Image: shots/a.png]");
  expect(sent.content[5].text).toBe("[Image: b.png]");
  // It is still there for the next message.
  expect(conversation.messages[2]).toMatchObject({
    attachments: [
      { label: "[Image: shots/a.png]" },
      { label: "[Image: b.png]" },
    ],
  });
});

test("goes on without the images if the model takes none", async () => {
  await enterWorkspace();
  await Bun.write("a.png", PNG);
  const replies = [read("a.png"), answer("I cannot see it."), answer("Hi.")];
  using model = startModel((request) =>
    imagesIn(request) > 0 ? undefined : replies.shift(),
  );
  const first = await runAgentTurn(model.config(), newConversation(), "look");
  expect(first.text).toBe("I cannot see it.");
  expect(model.requests.map(imagesIn)).toEqual([0, 1, 0]);
  expect(JSON.stringify(model.requests[2])).toContain(
    "does not seem to accept images",
  );
  // It is not tried again with every message.
  await runAgentTurn(model.config(), first.conversation, "hi");
  expect(model.requests.map(imagesIn)).toEqual([0, 1, 0, 0]);
});

test("does not hide another error behind the images", async () => {
  await enterWorkspace();
  await Bun.write("a.png", PNG);
  using model = startModel([read("a.png")], "something else is wrong");
  const error = await runAgentTurn(
    model.config(),
    newConversation(),
    "look",
  ).catch((cause: unknown) => cause as IncompleteTurnError);
  if (!(error instanceof IncompleteTurnError)) throw new Error("It worked.");
  expect(error.message).toContain("something else is wrong");
  // Nothing is lost for a model that does take images.
  expect(imagesIn(error.conversation.messages)).toBe(1);
});

test("says what is wrong with an image", async () => {
  await enterWorkspace();
  await Bun.write("fake.png", "no image");
  expect(executeTool("read_file", { path: "fake.png" }, 1_000)).rejects.toThrow(
    "Images cannot be shown here",
  );
  using model = startModel([read("fake.png", "none.png"), answer("ok")]);
  await runAgentTurn(model.config(), newConversation(), "look");
  const sent = JSON.stringify(model.requests[1].messages.at(-1));
  expect(sent).toContain("this kind of image cannot be read");
  expect(sent).toContain("none.png");
});

test("images leave the history together with old results", () => {
  const image = {
    label: "[Image: a.png]",
    mediaType: "image/png",
    data: "x".repeat(9_000),
  };
  const step = (id: string): Message[] => [
    {
      role: "assistant",
      content: [
        { type: "tool_use", id, name: "read_file", input: { path: "a.png" } },
      ],
    },
    {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content: "shown" }],
      attachments: [image],
    },
  ];
  const turn: Message[] = [
    { role: "user", content: "look" },
    ...["1", "2", "3", "4"].flatMap(step),
  ];
  const { messages } = compactTurn(turn, {
    maxHistoryChars: 16_000,
    maxHistoryMessages: 100,
  });
  const kept = messages.filter(
    (message) => message.role === "user" && message.attachments,
  );
  expect(kept.length).toBeGreaterThan(0);
  expect(kept.length).toBeLessThan(4);
  expect(messages.at(-1)).toMatchObject({ attachments: [image] });
});
