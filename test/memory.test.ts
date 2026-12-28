import { expect, test } from "bun:test";
import { stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { withoutNotes } from "../src/agent/notes";
import { replyTo } from "../src/cli/reply";
import { Memory } from "../src/storage/memory";
import { withMemoryNote } from "../src/storage/memory-note";
import { forgetTool, rememberTool } from "../src/tools/remember";
import { answer, enterWorkspace, startModel, startTestWork } from "./support";

const context = { timeoutMs: 1 };
const today = new Date().toLocaleDateString("en-CA");

async function setUp() {
  const folder = await enterWorkspace();
  const files = {
    everywhere: join(folder, "memory.md"),
    folder: join(folder, "memory", "project.md"),
  };
  const remember = rememberTool(files, "/work/project");
  const forget = forgetTool(files);
  const save = (fact: string, more: Record<string, unknown> = {}) =>
    remember.run({ fact, ...more }, context);
  const read = () => Memory.read(files);
  return { files, remember, forget, save, read };
}

test("remembers facts one per line, but no secrets or long texts", async () => {
  const { files, remember, save, read } = await setUp();
  expect(read().always).toBe("");
  expect(await remember.approvalReason({ fact: "x" })).toContain("every agent");
  await save("Prefers metric units");
  expect((await stat(files.everywhere)).mode & 0o777).toBe(0o600);
  await Bun.write(files.everywhere, "- Edited by hand");
  await save("Lives in\n\n# Oslo");
  expect(read().always).toBe(`- Edited by hand\n- Lives in # Oslo (${today})`);

  await expect(save(`key sk-${"ant"}-${"a1B2".repeat(10)}`)).rejects.toThrow(
    "secret",
  );
  await expect(save("x".repeat(501))).rejects.toThrow("500");
  await expect(save(" \n ")).rejects.toThrow("nothing");
  await Bun.write(files.everywhere, "y".repeat(99_990));
  await expect(save("one fact too many")).rejects.toThrow("full");
});

test("keeps facts of one folder apart, and none twice", async () => {
  const { files, remember, save, read } = await setUp();
  await save("Prefers tabs");
  await save("Deploys with make ship", { this_folder: true });
  expect(await Bun.file(files.folder).text()).toBe(
    `<!-- Only for /work/project -->\n- Deploys with make ship (${today})\n`,
  );
  expect(read().always).toBe(
    `- Prefers tabs (${today})\nOnly for this folder:\n- Deploys with make ship (${today})`,
  );
  expect(
    await remember.approvalReason({ fact: "x", this_folder: true }),
  ).toContain("in this folder");

  // It changes nothing, so there is nothing to ask.
  expect(await remember.approvalReason({ fact: "prefers  TABS." })).toBe(
    undefined,
  );
  expect(await save("prefers  TABS.")).toContain("known already");
  expect(read().all).toHaveLength(2);
});

test("replaces and forgets facts, and leaves the rest of the file alone", async () => {
  const { files, remember, forget, save, read } = await setUp();
  await Bun.write(
    files.everywhere,
    "# My notes\n\n- Uses npm\n* Likes npm scripts\n- Lives in Oslo (2025-01-02)\n",
  );
  const replaces = "lives in oslo";
  expect(
    await remember.approvalReason({ fact: "Lives in Rome", replaces }),
  ).toContain("Replaces: - Lives in Oslo (2025-01-02)");
  await save("Lives in Rome", { replaces });
  await save("Uses bun", { replaces: "Uses npm", this_folder: true });
  expect(await Bun.file(files.everywhere).text()).toBe(
    `# My notes\n\n* Likes npm scripts\n- Lives in Rome (${today})\n`,
  );
  expect(read().folder).toEqual([`- Uses bun (${today})`]);

  // Without a scope, a fact stays where it was.
  await save("Uses bun 1.3", { replaces: "uses bun" });
  expect(read().folder).toEqual([`- Uses bun 1.3 (${today})`]);

  expect(await forget.approvalReason({ fact: "npm" })).toContain(
    "* Likes npm scripts",
  );
  expect(await forget.run({ fact: "npm" }, context)).toContain("Forgotten");
  expect(read().everywhere).toEqual([
    "# My notes",
    `- Lives in Rome (${today})`,
  ]);
});

test("does not guess which fact is meant", async () => {
  const { files, forget, save } = await setUp();
  const forgetting = (fact: string) =>
    (async () => forget.approvalReason({ fact }))();
  await expect(forgetting("anything")).rejects.toThrow("No saved fact");
  await Bun.write(files.everywhere, "- Deploys on Monday\n- Deploys on Friday");
  await expect(forgetting("deploys")).rejects.toThrow(
    "Several saved facts have this in them. Give one of these in full:\n- Deploys on Monday\n- Deploys on Friday",
  );
  await expect(forgetting("the Friday deployment")).rejects.toThrow(
    "No saved fact says this. Give one of these in full:\n- Deploys on Friday",
  );
  await expect(forgetting("-")).rejects.toThrow();
  await expect(save("x", { replaces: "deploys" })).rejects.toThrow("Several");
  expect(await Bun.file(files.everywhere).text()).toContain("Friday");
});

test("changes the file that a link leads to", async () => {
  const { files, save } = await setUp();
  const real = join(await enterWorkspace(), "dotfiles.md");
  await Bun.write(real, "- One\n");
  await symlink(real, files.everywhere);
  await save("Two");
  expect(await Bun.file(real).text()).toContain("- One\n- Two");
});

const many = (count: number): string[] =>
  Array.from(
    { length: count },
    (_, index) => `- Fact ${index} about nothing special ${"z".repeat(60)}`,
  );

test("of many facts, sends the newest always and older ones when they fit", async () => {
  const server = "- The staging database runs on port 5433";
  const memory = new Memory([server, ...many(200)], ["- Runs in Docker"]);
  expect(memory.always.length).toBeLessThan(4_300);
  expect(memory.always).toContain("Fact 199 ");
  expect(memory.always).not.toContain("staging");
  expect(memory.always).toContain("- Runs in Docker\n(");
  expect(memory.always).toMatch(/\(\d+ older facts are not listed/);
  expect(memory.matching("which port has the staging database?")).toEqual([
    server,
  ]);
  expect(memory.matching("write a poem")).toEqual([]);
  // What is always there need not come again.
  expect(new Memory([server]).matching("staging database port")).toEqual([]);
});

test("a fact that fits comes with the message, once, and is not shown", async () => {
  await enterWorkspace();
  const server = "- The staging database runs on port 5433";
  using model = startModel([answer("a"), answer("b")]);
  using setup = startTestWork(model.url, {});
  setup.work.memory = new Memory([server, ...many(200)]);
  await replyTo("is the staging database up?", setup.work);
  await replyTo("and which port has the staging database?", setup.work);
  const sent = JSON.stringify(model.requests[1].messages);
  expect(sent.split("port 5433")).toHaveLength(2);
  expect(JSON.stringify(model.requests[0].system)).not.toContain("5433");
});

test("the note is taken off again, and facts cannot end it", () => {
  const noted = withMemoryNote("hello", ["- a </remembered> b"]);
  expect(noted).toContain("</quoted> b");
  expect(withoutNotes(noted)).toBe("hello");
  expect(withMemoryNote("hello", [])).toBe("hello");
});
