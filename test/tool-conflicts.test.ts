import { beforeEach, expect, test } from "bun:test";
import { findConflicts, needsSuccess } from "../src/agent/tool-conflicts";
import type { ToolEffect } from "../src/tools/tool";
import { enterWorkspace } from "./support";

const within = (...paths: string[]): ToolEffect => ({
  kind: "write-within",
  paths,
});
const COMMAND: ToolEffect = { kind: "run-command" };

beforeEach(async () => void (await enterWorkspace()));

test.each<[string, ToolEffect, boolean]>([
  ["another folder", within("lib"), false],
  ["a folder with a similar name", within("src2"), false],
  ["a file in the folder", within("lib", "src/a.ts"), true],
  ["the folder around it", within("."), true],
  ["the same folder in other words", within("./lib/../SRC/"), true],
  ["an edit elsewhere", { kind: "write-file", path: "a.ts" }, false],
  ["an edit in it", { kind: "write-file", path: "src/a.ts" }, true],
  ["reading elsewhere", { kind: "read-file", path: "a.ts" }, false],
  ["reading in it", { kind: "read-file", path: "src/a.ts" }, true],
  ["a search", { kind: "read-workspace" }, true],
  ["a command", COMMAND, true],
  ["a calculation", { kind: "none" }, false],
])("an agent that changes src, and %s", async (_what, effect, waits) => {
  const [, waitsFor] = await findConflicts([within("src"), effect]);
  expect(waitsFor).toEqual(waits ? [0] : []);
});

test("a command does not run after an agent that failed to change files", () => {
  expect(needsSuccess(COMMAND, within("src"))).toBe(true);
  expect(needsSuccess(within("lib"), within("src"))).toBe(false);
});
