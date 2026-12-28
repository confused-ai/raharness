import { findProgram } from "../outside-programs";
import type { When } from "./when";

/** The program that the system starts for a task. */
export type Start = {
  /** The program and its arguments. */
  command: string[];
  folder: string;
  /** The user's PATH: tools and servers are looked for in it. */
  path: string;
  /** For what goes wrong before the program can save it. */
  log: string;
};

/** Starts programs at set times, also when the harness is closed. */
export type SystemScheduler = {
  add(name: string, when: When, start: Start): Promise<void>;
  /** Also stops a run. Does nothing if it is not there. */
  remove(name: string): Promise<void>;
  /** For the last run of a task, which this must not stop. */
  finish(name: string): Promise<void>;
  /** Starts it now, as it would start by itself. */
  startNow(name: string): Promise<void>;
};

/** Runs a program of the system. Throws with what it says if it fails. */
export async function runSystem(...command: string[]): Promise<void> {
  const [name = "", ...args] = command;
  const file = findProgram(name);
  if (!file) throw new Error(`${name} is not installed.`);
  const program = Bun.spawn([file, ...args], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  const said = (await new Response(program.stderr).text()).trim();
  if ((await program.exited) !== 0)
    throw new Error(`${command.slice(0, 2).join(" ")} failed. ${said}`.trim());
}
