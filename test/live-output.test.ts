import { expect, test } from "bun:test";
import { OutputTail } from "../src/tools/output";
import { Toolbox } from "../src/tools/toolbox";
import { runCommand } from "../src/tools/run-command";
import { enterWorkspace } from "./support";

const token = `ghp_${"a1B2".repeat(9)}`;

test("the latest output has only complete lines, and no secrets", () => {
  const tail = new OutputTail();
  tail.add("one\n\ntwo\nthr");
  expect(tail.latest(3)).toEqual(["one", "two"]);
  tail.add("ee\nfour\n");
  expect(tail.latest(3)).toEqual(["two", "three", "four"]);
  // A progress bar draws over the same line.
  tail.add("10%\r20%\r");
  expect(tail.latest(1)).toEqual(["20%"]);

  tail.add(`token ${token.slice(0, 20)}`);
  expect(tail.latest(3).join("\n")).not.toContain("ghp_");
  tail.add(`${token.slice(20)}\n`);
  expect(tail.latest(1)).toHaveLength(1);
  expect(tail.latest(3).join("\n")).not.toContain(token);
});

test("a private key is not shown while it is being printed", () => {
  const body = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7";
  const tail = new OutputTail();
  tail.add("-----BEGIN PRIVATE KEY-----\n");
  for (let line = 0; line < 9; line++) {
    tail.add(`${body}\n`);
    expect(tail.latest(3).join("\n")).not.toContain(body);
  }
  tail.add("-----END PRIVATE KEY-----\nafter\n");
  expect(tail.latest(3).join("\n")).not.toContain(body);
  expect(tail.latest(1)).toEqual(["after"]);
});

test("a cut in very long output never leaves a part of a secret", () => {
  const tail = new OutputTail();
  tail.add(`${"x".repeat(100)} ${token}`);
  tail.add(`${"y".repeat(15_990)}\nend\n`);
  expect(tail.latest(3)).toEqual(["end"]);
});

test("a command shows its output while it runs", async () => {
  await enterWorkspace();
  const seen: string[][] = [];
  const command = "echo first; sleep 0.4; echo second; sleep 0.4";
  const result = await new Toolbox([runCommand]).execute(
    "run_command",
    { command },
    { timeoutMs: 10_000, onOutput: (latest) => void seen.push(latest) },
  );
  expect(seen).toContainEqual(["first"]);
  expect(seen.at(-1)).toEqual(["first", "second"]);
  expect(result).toContain("second");
  const { length } = seen;
  await Bun.sleep(400);
  expect(seen).toHaveLength(length);
});
