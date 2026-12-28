import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TurnFiles } from "../src/agent/turn-files";
import { KnownResults, Repairs, Verification } from "../src/agent/verify";
import { FileHistory } from "../src/storage/file-history";
import { createDocument } from "../src/tools/create-document";
import type { Message } from "../src/types";
import { enterWorkspace } from "./support";

let outside: string;
let ids = 0;

beforeEach(async () => {
  outside = await mkdtemp(join(tmpdir(), "harness-writing-"));
  await enterWorkspace();
});
afterEach(() => rm(outside, { recursive: true, force: true }));

const user = (content: string): Message => ({ role: "user", content });

/** A call and its result, as the conversation has them. */
function used(
  name: string,
  input: Record<string, unknown>,
  content: string,
  is_error?: boolean,
): Message[] {
  const id = `call-${ids++}`;
  return [
    { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
    {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content, is_error }],
    },
  ];
}

function start({ hasVersions = true, checks = true } = {}) {
  const files = new TurnFiles(async () => {
    if (!hasVersions) throw new Error("No versions here.");
    return FileHistory.open(process.cwd(), join(outside, "files"));
  });
  const verification = new Verification({
    files,
    checks: async () => ({
      reason: "no checks were found",
      isWanted: false,
      areMissing: checks,
    }),
    run: () => Promise.reject(new Error("There is nothing to run.")),
    timeoutMs: 1_000,
    known: new KnownResults(),
  });
  const messages: Message[] = [user("Do it.")];
  return {
    verification,
    messages,
    write: async (path: string, content: string) => {
      await verification.beforeTool({ kind: "write-file", path });
      await Bun.write(path, content);
      messages.push(...used("write_file", { path, content }, "File written."));
    },
    makes: async (path: string, content: string) => {
      const input = { path, content };
      await verification.beforeTool({ kind: "write-file", path });
      await createDocument.run(input, { timeoutMs: 1, maxOutputChars: 1 });
      messages.push(...used("create_document", input, "File written."));
    },
    verdict: (reply = "Done.") =>
      verification.verify({ messages, reply, system: "" }),
  };
}

test("says nothing about texts that have nothing to check", async () => {
  const work = start();
  await work.write("notes.md", "# Notes\n\nSome thoughts on 3 topics.\n");
  expect(await work.verdict()).toBeUndefined();
});

test("a page that nothing has named is made up", async () => {
  const work = start();
  work.messages.push(
    ...used("web_search", { query: "bun" }, "1. Bun\n   https://bun.sh/docs"),
    ...used("fetch_url", { url: "https://bun.sh/docs" }, "Docs of Bun"),
  );
  expect(await work.verdict("See https://bun.sh/docs/.")).toEqual({
    status: "verified",
    summary: "Verified. Passed: 1 cited page was opened.",
  });
  const wrong = await work.verdict("See https://bun.sh/made-up-page.");
  expect(wrong!.status).toBe("failed");
  expect(wrong!.failure!.output).toContain("https://bun.sh/made-up-page");
});

test("a page from the search results that was not opened is a doubt", async () => {
  const work = start();
  work.messages.push(
    ...used("web_search", { query: "bun" }, "1. Bun\n   https://bun.sh/docs"),
    ...used("fetch_url", { url: "https://bun.sh/docs" }, "HTTP 404", true),
  );
  const verdict = await work.verdict("See https://bun.sh/docs.");
  expect(verdict!.status).toBe("not_checked");
  expect(verdict!.summary).toContain("found but not opened");
});

test("addresses are left alone if the web was not used", async () => {
  expect(await start().verdict("See https://bun.sh/docs.")).toBeUndefined();
});

test("links must lead to files, but only the new ones count", async () => {
  await Bun.write("docs/guide.md", "[old](gone.md)\n");
  await Bun.write("docs/setup.md", "Setup\n");
  const work = start();
  await work.write(
    "docs/guide.md",
    "[old](gone.md) [a](setup.md#x) [b](setup)\n",
  );
  expect((await work.verdict())!.summary).toBe(
    "Verified. Passed: 2 links in docs/guide.md lead to files.",
  );
  await work.write("docs/guide.md", "[old](gone.md) [a](install.md)\n");
  const verdict = await work.verdict();
  expect(verdict!.status).toBe("failed");
  expect(verdict!.summary).toContain("do not exist: install.md");
});

const TABLE = (total: number) =>
  `# Costs\n\n| Item | Cost |\n| --- | ---: |\n| Room | 410 |\n| Food | 275 |\n| Total | ${total} |\n`;

test("a wrong total is asked about once, and then left to the user", async () => {
  const work = start();
  work.messages.push(
    ...used("read_file", { path: "costs.csv" }, "Room,410\nFood,275"),
  );
  await work.makes("costs.docx", TABLE(695));
  const first = await work.verdict();
  expect(first!.status).toBe("failed");
  expect(first!.summary).toContain("Total 695");
  const note = new Repairs().next(first!.failure, 100_000)!;
  expect(JSON.stringify(note.content)).toContain("compared what you wrote");
  expect((await work.verdict())!.status).toBe("not_checked");

  await work.makes("costs.docx", TABLE(685));
  expect((await work.verdict())!.summary).toBe(
    "Verified. Passed: 1 total in costs.docx adds up.",
  );
});

test("names numbers that no source has", async () => {
  const work = start();
  work.messages.push(
    ...used("read_file", { path: "a.csv" }, "Sales: 1,240 in 2025"),
  );
  await work.makes("a.pdf", "# Sales\n\nWe sold 1,240, which is 18% more.\n");
  // To read its own work is no proof.
  work.messages.push(...used("read_file", { path: "a.pdf" }, "18% more"));
  const verdict = await work.verdict();
  expect(verdict!.status).toBe("not_checked");
  expect(verdict!.summary).toContain("18%");
  expect(verdict!.summary).not.toContain("1,240");
});

test("follows files that were sorted into folders", async () => {
  for (const name of ["a.jpg", "b.csv", "c.txt"]) await Bun.write(name, name);
  const work = start();
  await work.verification.beforeTool({ kind: "run-command" });
  await mkdir("sorted");
  await rename("a.jpg", "sorted/a.jpg");
  await rename("b.csv", "sorted/b.csv");
  expect((await work.verdict())!.summary).toBe(
    "Verified. Passed: all 2 moved files are complete.",
  );
  await rm("c.txt");
  const verdict = await work.verdict();
  expect(verdict!.status).toBe("not_checked");
  expect(verdict!.summary).toContain("c.txt");
});

test("also checks documents in a folder without versions", async () => {
  const work = start({ hasVersions: false });
  await work.makes("costs.pdf", TABLE(695));
  expect((await work.verdict())!.summary).toContain("Total 695");
});

test("says both what the project and what the texts are like", async () => {
  const work = start({ checks: false });
  await work.write("code.ts", "1;\n");
  await work.write("readme.md", "[code](code.ts)\n");
  expect(await work.verdict()).toMatchObject({
    status: "not_checked",
    summary:
      "Not checked: no checks were found. Passed: 1 link in readme.md leads to a file.",
  });
});
