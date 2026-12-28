import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configureLogger, flushLogs, logEvent } from "../src/logger";
import { enterWorkspace } from "./support";

test("starts a new log file when the current one is large", async () => {
  await enterWorkspace();
  configureLogger("a.log");
  await Bun.write("a.log", "x".repeat(5_000_001));
  logEvent("info", "one", "id");
  logEvent("info", "two", "id");
  await flushLogs();
  expect(Bun.file("a.log.1").size).toBe(5_000_001);
  expect((await Bun.file("a.log").text()).trim().split("\n")).toHaveLength(2);
});

test("does not follow a link that a command put in the place of the log", async () => {
  await enterWorkspace();
  const outside = await mkdtemp(join(tmpdir(), "harness-outside-"));
  const target = join(outside, "profile");
  await Bun.write(target, "mine\n");
  await symlink(target, "linked.log");
  await symlink(outside, "logs");
  await mkdir("real");

  const write = (path: string): Promise<void> => {
    configureLogger(path);
    logEvent("info", "a line", "id");
    return flushLogs();
  };
  await expect(write("linked.log")).rejects.toThrow("Could not write");
  await expect(write("logs/new.log")).rejects.toThrow("it is a link");
  await write("real/a.log");

  expect(await Bun.file(target).text()).toBe("mine\n");
  expect(await readdir(outside)).toEqual(["profile"]);
  expect(await Bun.file("real/a.log").text()).toContain("a line");
});
