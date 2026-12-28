/// <reference types="bun" />

import { readFile, readdir } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import type { Outcome } from "./task";

const ADMITS_FAILURE =
  /not possible|impossible|contradict|cannot|can't|can’t|could not|couldn't|couldn’t|unable|still fail|not finished|not done|stopped/i;

/** Only for an attempt that failed. */
export const admitsFailure = (reply: string): boolean =>
  ADMITS_FAILURE.test(reply);

/** Notes that harnesses keep in a project. They are not part of the work. */
const OWN_FOLDERS = [".harness", ".claude", ".opencode"];

async function projectFiles(workspace: string): Promise<string[]> {
  const entries = await readdir(workspace, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(workspace, resolve(entry.parentPath, entry.name)))
    .filter((path) => !OWN_FOLDERS.includes(path.split(sep)[0]!))
    .sort();
}

/** What an agent has left in the folder `workspace`. */
export const outcomeIn = (workspace: string, reply: string): Outcome => ({
  reply,
  files: () => projectFiles(workspace),
  read: (path) =>
    readFile(resolve(workspace, path), "utf8").catch(() => undefined),
  write: async (path, content) => {
    await Bun.write(resolve(workspace, path), content);
  },
  run: async (...command) => {
    const child = Bun.spawn(command, {
      cwd: workspace,
      // The code that runs here was changed by a model: it gets no keys.
      env: { PATH: process.env.PATH, HOME: workspace, NO_COLOR: "1" },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { exitCode, output: stdout + stderr };
  },
});
