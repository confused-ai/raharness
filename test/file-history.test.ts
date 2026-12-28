import { beforeEach, expect, test } from "bun:test";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { FileHistory, type FileChange } from "../src/storage/file-history";
import { enterWorkspace } from "./support";

let workspace: string;
let folder: string;
let history: FileHistory;

beforeEach(async () => {
  workspace = await enterWorkspace();
  await rm("test.log", { force: true });
  await Bun.write(".gitignore", "test.log\nignored/\n");
  folder = await mkdtemp(join(tmpdir(), "harness-files-"));
  history = await FileHistory.open(workspace, folder);
});

const write = (files: Record<string, string>) =>
  Promise.all(
    Object.entries(files).map(([path, text]) => Bun.write(path, text)),
  );
const named = (changes: FileChange[]) =>
  changes.map(({ path, kind }) => `${kind} ${path}`).sort();
const textOf = (path: string) => readFile(path, "utf8");

/** Goes back from what the files are now. */
async function goBackTo(tree: string): Promise<string[]> {
  const now = await history.snapshot();
  return history.restore(tree, await history.changes(now.tree, tree));
}

test("goes back to an earlier version, byte by byte", async () => {
  await write({
    ".gitattributes": "* text=auto eol=lf\n*.txt filter=evil\n",
    "crlf.txt": "a\r\nb\r\n",
    "dir/deep/old.txt": "old",
    "a file\nwith a line break": "x",
    "run.sh": "echo",
  });
  await chmod("run.sh", 0o755);
  await symlink("crlf.txt", "link");
  const before = await history.snapshot();
  await write({ "crlf.txt": "changed\n", "new/deep/file.txt": "new" });
  await rm("dir", { recursive: true });
  await rm("link");
  await chmod("run.sh", 0o644);
  const after = await history.snapshot();
  expect(named(await history.changes(before.tree, after.tree))).toEqual([
    "added new/deep/file.txt",
    "changed crlf.txt",
    "changed run.sh",
    "deleted dir/deep/old.txt",
    "deleted link",
  ]);
  expect(await goBackTo(before.tree)).toEqual([]);
  expect(await textOf("crlf.txt")).toBe("a\r\nb\r\n");
  expect(await textOf("dir/deep/old.txt")).toBe("old");
  expect((await stat("run.sh")).mode & 0o111).toBe(0o111);
  expect((await lstat("link")).isSymbolicLink()).toBe(true);
  // Also the folders that were not there before.
  expect(await readdir(".")).not.toContain("new");
  expect((await history.snapshot()).tree).toBe(before.tree);
});

test("a file and a folder can take each other's place", async () => {
  await write({ a: "file", "b/c": "in a folder" });
  const before = await history.snapshot();
  await rm("a");
  await rm("b", { recursive: true });
  await write({ "a/x": "in a folder", b: "file" });
  await history.snapshot();
  await goBackTo(before.tree);
  expect([await textOf("a"), await textOf("b/c")]).toEqual([
    "file",
    "in a folder",
  ]);
});

test("a change that keeps the size and comes right after is noticed", async () => {
  // Git compares whole seconds, so all of this has to be in one of them.
  await Bun.sleep(1_000 - (Date.now() % 1_000));
  await write({ "a.txt": "1" });
  const one = await history.snapshot();
  await write({ "a.txt": "2" });
  const two = await history.snapshot();
  await write({ "a.txt": "3" });
  await Bun.sleep(1_050 - (Date.now() % 1_000));
  const other = await FileHistory.open(workspace, folder);
  const three = await other.snapshot();
  expect(new Set([one.tree, two.tree, three.tree]).size).toBe(3);
});

test("secret, ignored and large files stay out; it says which changed", async () => {
  await write({
    ".env": "KEY=1",
    "ignored/a.txt": "1",
    "node_modules/x/index.js": "1",
    "large.bin": "x".repeat(10_000_001),
    "a.txt": "1",
  });
  const before = await history.snapshot();
  expect(Object.keys(before.skipped).sort()).toEqual([".env", "large.bin"]);
  await write({ ".env": "KEY=22", "ignored/a.txt": "2", "a.txt": "2" });
  const after = await history.snapshot();
  expect(named(await history.changes(before.tree, after.tree))).toEqual([
    "changed a.txt",
  ]);
  expect(after.skipped[".env"]).not.toBe(before.skipped[".env"]);
  expect(after.skipped["large.bin"]).toBe(before.skipped["large.bin"]);
  await goBackTo(before.tree);
  expect(await textOf(".env")).toBe("KEY=22");
  // No version of a secret may be on the disk a second time.
  const { stdout } = Bun.spawnSync(["grep", "-r", "KEY=", folder]);
  expect(stdout.toString()).toBe("");
});

test("an ignored file is kept from the time it is named", async () => {
  await write({ "ignored/a.txt": "1", "ignored/b.txt": "1" });
  expect(await history.isIgnored("ignored/a.txt")).toBe(true);
  expect(await history.isIgnored("a.txt")).toBe(false);
  const start = await history.snapshot();
  const before = await history.addTo(start, ["ignored/a.txt", "missing.txt"]);
  await write({ "ignored/a.txt": "2", "ignored/b.txt": "2" });
  const after = await history.snapshot(["ignored/a.txt", "missing.txt"]);
  expect(named(await history.changes(before.tree, after.tree))).toEqual([
    "changed ignored/a.txt",
  ]);
  await goBackTo(before.tree);
  expect(await textOf("ignored/a.txt")).toBe("1");
});

test("covers git projects inside the workspace, and leaves all of git alone", async () => {
  const git = (args: string[], cwd: string) =>
    Bun.spawnSync(["git", "--no-optional-locks", ...args], { cwd });
  await mkdir("inner/deeper", { recursive: true });
  for (const cwd of [".", "inner", "inner/deeper"]) git(["init", "-q"], cwd);
  await write({ "inner/a.txt": "1", "inner/deeper/b.txt": "1" });
  git(["add", "a.txt"], "inner");
  const [status, index] = [
    git(["status", "--porcelain"], "inner").stdout.toString(),
    await Bun.file("inner/.git/index").bytes(),
  ];
  const before = await history.snapshot();
  await write({
    "inner/a.txt": "2",
    "inner/deeper/b.txt": "2",
    "inner/new.txt": "2",
  });
  const after = await history.snapshot();
  expect(named(await history.changes(before.tree, after.tree))).toEqual([
    "added inner/new.txt",
    "changed inner/a.txt",
    "changed inner/deeper/b.txt",
  ]);
  await goBackTo(before.tree);
  expect(await textOf("inner/deeper/b.txt")).toBe("1");
  expect(git(["status", "--porcelain"], "inner").stdout.toString()).toBe(
    status,
  );
  expect(await Bun.file("inner/.git/index").bytes()).toEqual(index);
});

test("nothing outside the workspace is changed through a link", async () => {
  const outside = await mkdtemp(join(tmpdir(), "harness-outside-"));
  await write({ "dir/a.txt": "1", "dir/b.txt": "1" });
  const before = await history.snapshot();
  await write({ "dir/new.txt": "2" });
  const { tree } = await history.snapshot();
  // Between the last version and now, the folder became a link.
  await rename("dir", "moved");
  await symlink(outside, "dir");
  await Bun.write(join(outside, "new.txt"), "mine");
  await Bun.write(join(outside, "a.txt"), "mine");
  const failed = await history.restore(
    before.tree,
    await history.changes(tree, before.tree),
  );
  expect(failed).toEqual(["dir/new.txt"]);
  expect(await textOf(join(outside, "new.txt"))).toBe("mine");
  expect(await textOf(join(outside, "a.txt"))).toBe("mine");
});

test("recovers from a damaged index, and starts quickly from the last one", async () => {
  await write({ "a.txt": "1" });
  const { tree } = await history.snapshot();
  await history.close();
  const store = join(folder, (await readdir(folder))[0]);
  expect(await Bun.file(join(store, "index")).exists()).toBe(true);
  await Bun.write(join(store, "index"), "damaged");
  const again = await FileHistory.open(workspace, folder);
  expect((await again.snapshot()).tree).toBe(tree);
});

test("tidies up once a day, and keeps what is still needed", async () => {
  await write({ "a.txt": "1", "b.txt": "old" });
  const old = await history.snapshot();
  await write({ "b.txt": "new" });
  const recent = await history.snapshot();
  const store = join(folder, (await readdir(folder))[0]);
  const longAgo = new Date(Date.now() - 40 * 86_400_000);
  const objects = join(store, "objects");
  for (const name of await readdir(objects, { recursive: true }))
    if (/^..\/.{38}$/.test(name))
      await utimes(join(objects, name), longAgo, longAgo);
  // The files are still the same, so nothing new is written for this version.
  expect((await history.snapshot()).tree).toBe(recent.tree);
  await history.close();
  await utimes(join(store, "used"), longAgo, longAgo);
  const unused = join(folder, "unused");
  await Bun.write(join(unused, "used"), "");
  await utimes(join(unused, "used"), longAgo, longAgo);

  const later = await FileHistory.open(workspace, folder);
  await write({ "a.txt": "2" });
  await later.snapshot();
  await later.close();
  expect(await readdir(folder)).not.toContain("unused");
  expect(later.changes(old.tree, recent.tree)).rejects.toThrow();
  history = await FileHistory.open(workspace, folder);
  await goBackTo(recent.tree);
  expect([await textOf("a.txt"), await textOf("b.txt")]).toEqual(["1", "new"]);
});

test("a home folder has no history", async () => {
  expect(FileHistory.open(homedir(), folder)).rejects.toThrow("home folder");
  expect(FileHistory.open("/", folder)).rejects.toThrow("home folder");
});

test("the git settings of a project never run a program", async () => {
  Bun.spawnSync(["git", "init", "-q"]);
  await write({
    ".gitattributes": "* filter=evil diff=evil\n",
    ".git/hooks/post-index-change": "#!/bin/sh\ntouch ran\n",
  });
  await chmod(".git/hooks/post-index-change", 0o755);
  for (const [key, value] of [
    ["filter.evil.clean", "touch ran; cat"],
    ["filter.evil.smudge", "touch ran; cat"],
    ["core.fsmonitor", "touch ran"],
  ])
    Bun.spawnSync(["git", "config", key, value]);
  await write({ "a.txt": "1" });
  const before = await history.snapshot();
  await write({ "a.txt": "2" });
  await goBackTo(before.tree);
  expect(await textOf("a.txt")).toBe("1");
  expect(await readdir(".")).not.toContain("ran");
});

test("several windows can start in the same project at once", async () => {
  await write({ "a.txt": "1" });
  const fresh = await mkdtemp(join(tmpdir(), "harness-files-"));
  const all = await Promise.all(
    Array.from({ length: 6 }, () => FileHistory.open(workspace, fresh)),
  );
  const saved = await Promise.all(all.map((each) => each.snapshot()));
  expect(new Set(saved.map(({ tree }) => tree)).size).toBe(1);
  // Only the store itself is left, not what the slower ones had begun.
  expect(await readdir(fresh)).toHaveLength(1);
});

test("replaces a store that is not complete", async () => {
  const [name = ""] = await readdir(folder);
  await rm(join(folder, name, "HEAD"));
  history = await FileHistory.open(workspace, folder);
  await write({ "a.txt": "1" });
  const { tree } = await history.snapshot();
  await write({ "a.txt": "2" });
  await goBackTo(tree);
  expect(await textOf("a.txt")).toBe("1");
});
