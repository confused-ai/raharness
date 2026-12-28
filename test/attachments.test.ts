import { expect, test } from "bun:test";
import type { Key } from "ink";
import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildContext,
  historySize,
  MAX_ATTACHED_CHARS,
  newConversation,
} from "../src/agent/history";
import {
  droppedFiles,
  labelOf,
  loadFile,
  type Clipboard,
  withoutLabels,
} from "../src/cli/attachments";
import { Prompt } from "../src/cli/terminal/prompt";
import type { Message } from "../src/types";
import { enterWorkspace, PNG } from "./support";

/** A folder outside the workspace, with these files. */
async function filesOutside(files: Record<string, string | Buffer>) {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "outside-")));
  for (const [name, contents] of Object.entries(files))
    await Bun.write(join(folder, name), contents);
  return (name: string) => join(folder, name);
}

function startPrompt(clipboard: Clipboard = { paths: [] }) {
  const said: string[] = [];
  const prompt = new Prompt(
    async () => [],
    () => undefined,
    (text) => said.push(text),
    () => clipboard,
  );
  const press = (key: Partial<Key>, letter = "") =>
    prompt.key(letter, key as Key, 80);
  return { prompt, said, press };
}

test("only a paste that is nothing but paths of files counts as files", async () => {
  await enterWorkspace();
  const at = await filesOutside({ "a.png": PNG, "b (1) it's.txt": "b" });
  const [a, b] = [at("a.png"), at("b (1) it's.txt")];
  const escaped = b.replace(/[ ()']/g, "\\$&");
  expect(droppedFiles(a)).toEqual([a]);
  expect(droppedFiles(b)).toEqual([b]);
  expect(droppedFiles(` ${escaped} `)).toEqual([b]);
  expect(droppedFiles(`'${a}'`)).toEqual([a]);
  expect(droppedFiles(pathToFileURL(b).href)).toEqual([b]);
  expect(droppedFiles(`${a} ${escaped}`)).toEqual([a, b]);
  expect(droppedFiles(`${a}\n"${b}"`)).toEqual([a, b]);
  for (const text of [
    `${a} is wrong`,
    `${a}.missing`,
    at("."),
    "a.png",
    "/model",
    "/",
    "",
    "'/it",
  ])
    expect(droppedFiles(text)).toBeUndefined();
});

test("files get a label, which is removed as a whole", async () => {
  await enterWorkspace();
  const at = await filesOutside({ "a.png": PNG, "notes.md": "remember" });
  const { prompt, press } = startPrompt();
  prompt.paste("see");
  prompt.paste(`${at("a.png")} ${at("notes.md")}`);
  expect(prompt.draft.text).toBe("see [Image #1: a.png] [File #2: notes.md] ");
  press({ backspace: true });
  press({ backspace: true });
  expect(prompt.draft.text).toBe("see [Image #1: a.png] ");
  const image = {
    label: "[Image #1: a.png]",
    path: at("a.png"),
    mediaType: "image/png",
    data: PNG.toString("base64"),
  };
  expect(press({ return: true })).toEqual({
    shown: "see [Image #1: a.png]",
    text: "see [Image #1: a.png]",
    attachments: [image],
  });
  // The same message again, from the history.
  press({ upArrow: true });
  expect(press({ return: true })?.attachments).toEqual([image]);
});

test("a terminal that does not mark pastes can be used as well", async () => {
  await enterWorkspace();
  const at = await filesOutside({ "a.png": PNG });
  const { prompt } = startPrompt();
  prompt.key(at("a.png"), {} as Key, 80);
  expect(prompt.draft.text).toBe("[Image #1: a.png] ");
});

test("adds copied files and images, also when the terminal pastes nothing", async () => {
  await enterWorkspace();
  const at = await filesOutside({ "a.png": PNG });
  const image = { ...loadFile(at("a.png")), name: undefined };
  const copied = startPrompt({ paths: [], image });
  copied.press({ ctrl: true }, "v");
  copied.prompt.paste("");
  expect(copied.prompt.draft.text).toBe("[Image #1] [Image #2] ");
  const files = startPrompt({ paths: [at("a.png")] });
  files.press({ ctrl: true }, "v");
  expect(files.prompt.draft.text).toBe("[Image #1: a.png] ");
  const nothing = startPrompt();
  nothing.press({ ctrl: true }, "v");
  expect(nothing.prompt.isEmpty).toBe(true);
  expect(nothing.said).toEqual(["No copied image or file was found."]);
});

test("of files that the agent can read, only the path is added", async () => {
  const workspace = await enterWorkspace();
  await mkdir("src");
  await Bun.write("src/a.ts", "a");
  await Bun.write("shot.png", PNG);
  const { prompt, press } = startPrompt();
  prompt.paste(join(workspace, "src/a.ts"));
  expect(prompt.draft.text).toBe("src/a.ts ");
  // It cannot read an image, so mentioning one attaches it.
  prompt.paste("and @shot.png, not @gone.png");
  expect(press({ return: true })?.attachments).toEqual([]);
  prompt.paste("and @shot.png");
  expect(press({ return: true })?.attachments).toMatchObject([
    { label: "@shot.png", mediaType: "image/png" },
  ]);
});

test("secrets and unreadable files are not attached", async () => {
  await enterWorkspace();
  const at = await filesOutside({
    ".env": "KEY=1",
    "data.bin": Buffer.from([1, 0, 2]),
    "long.txt": "x".repeat(100_001),
  });
  const { prompt, said, press } = startPrompt();
  for (const name of [".env", "data.bin", "long.txt"]) prompt.paste(at(name));
  expect(said).toEqual([
    "Only the path was added: it may contain secrets.",
    "Only the path was added: this kind of file cannot be read.",
    "Only the path was added: it is longer than 100,000 characters.",
  ]);
  expect(prompt.draft.text).toContain(at(".env"));
  expect(press({ return: true })?.attachments).toEqual([]);
});

test("labels are short and cannot be broken by a name", () => {
  const file = { kind: "File", content: { text: "" } } as const;
  expect(labelOf({ ...file, name: "a]\u001b[31m\nb.txt" }, 1)).not.toMatch(
    /[\u001b\n]|\].+\]/,
  );
  expect(labelOf({ ...file, name: `${"x".repeat(99)}.txt` }, 2)).toMatch(
    /^\[File #2: x+…xxxx\.txt\]$/,
  );
});

test.if(process.platform === "darwin")(
  "makes large images smaller and converts other kinds",
  async () => {
    await enterWorkspace();
    const at = await filesOutside({ "a.png": PNG });
    const sips = (...args: string[]) =>
      expect(Bun.spawnSync(["sips", ...args]).exitCode).toBe(0);
    sips("-z", "10", "2500", at("a.png"), "--out", at("wide.png"));
    sips("-s", "format", "tiff", at("a.png"), "--out", at("a.tiff"));
    const { content } = loadFile(at("wide.png"));
    if (!("data" in content)) throw new Error("Not an image.");
    // The width of a PNG file.
    expect(Buffer.from(content.data, "base64").readUInt32BE(16)).toBe(2_000);
    expect(loadFile(at("a.tiff"))).toMatchObject({
      kind: "Image",
      content: { mediaType: "image/png" },
    });
  },
);

test("too many files in one conversation: the newest are sent", () => {
  const data = "x".repeat(MAX_ATTACHED_CHARS * 0.6);
  const withImage = (label: string): Message => ({
    role: "user",
    content: label,
    attachments: [{ label, mediaType: "image/png", data }],
  });
  const messages: Message[] = [
    withImage("old"),
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "hm", signature: "s" },
        { type: "text", text: "ok" },
      ],
    } as Message,
    withImage("new"),
  ];
  // An image does not count by the length of its data.
  expect(historySize(messages)).toBeLessThan(20_000);
  const sent = buildContext(
    { ...newConversation(), messages },
    { maxHistoryChars: 100_000, maxHistoryMessages: 100 },
  ).messages;
  expect(sent[0]).toMatchObject({
    attachments: [{ label: "old", text: expect.stringContaining("removed") }],
  });
  expect(sent[1].content).toEqual([{ type: "text", text: "ok" }]);
  expect(sent[2]).toEqual(messages[2]);
});

test("a label in a message leaves only the name when skills are matched", () => {
  const image = { kind: "Image", name: "my shot.png", content: [] } as any;
  const text = `${labelOf(image, 1)} and ${labelOf({ ...image, name: "" }, 2)}`;
  expect(withoutLabels(`${text}: what is [it]?`)).toBe(
    "my shot.png and : what is [it]?",
  );
});
