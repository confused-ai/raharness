import { expect, test } from "bun:test";
import { chmod, mkdtemp, realpath, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { findProgram, outsidePath } from "../src/outside-programs";
import { enterWorkspace } from "./support";

async function addProgram(folder: string): Promise<string> {
  const file = join(folder, "tool");
  await Bun.write(file, "#!/bin/sh\n");
  await chmod(file, 0o755);
  return file;
}

test("a program that a command put in the workspace never runs outside the sandbox", async () => {
  const workspace = await enterWorkspace();
  const outside = await realpath(await mkdtemp(join(tmpdir(), "programs-")));
  const bin = join(workspace, "node_modules/.bin");
  const planted = await addProgram(bin);
  const find = (...folders: string[]) =>
    findProgram("tool", workspace, folders.join(delimiter));

  expect(find(bin)).toBeUndefined();
  expect(find("node_modules/.bin")).toBeUndefined();
  expect(find("")).toBeUndefined();

  // The same through links from elsewhere, to its folder and to the file.
  await symlink(bin, join(outside, "linked"));
  await symlink(planted, join(outside, "tool"));
  expect(find(join(outside, "linked"))).toBeUndefined();
  expect(find(outside)).toBeUndefined();

  const real = await addProgram(join(outside, "bin"));
  expect(find(bin, join(outside, "bin"))).toBe(real);
  expect(
    outsidePath(workspace, [bin, ".", join(outside, "bin")].join(delimiter)),
  ).toBe(join(outside, "bin"));
});
