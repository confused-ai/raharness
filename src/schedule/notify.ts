import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { isInstalled } from "../installed";
import { findProgram } from "../outside-programs";
import { printable } from "../printable";

const MAX_CHARS = 200;

/** Comes with the installed program; see scripts/macos-app.ts. */
const macApp = (): string =>
  join(homedir(), "Applications/Raharness.app/Contents/MacOS/applet");

/**
 * What to start, the best first. The texts are arguments or variables, so nothing
 * in them can be run.
 */
function programsFor(title: string, text: string): string[][] {
  if (process.platform === "linux") return [["notify-send", "--", title, text]];
  if (process.platform !== "darwin") return [];
  return [
    // With our name and icon.
    ...(isInstalled ? [[macApp()]] : []),
    [
      "osascript",
      "-e",
      "on run argv",
      "-e",
      "display notification (item 2 of argv) with title (item 1 of argv)",
      "-e",
      "end run",
      "--",
      title,
      text,
    ],
  ];
}

/** Shows a message on the desktop, if there is one. */
export async function notify(title: string, text: string): Promise<void> {
  const shownTitle = printable(title, MAX_CHARS);
  const shownText = printable(text, MAX_CHARS);
  for (const [name = "", ...args] of programsFor(shownTitle, shownText)) {
    // Our own app has a fixed place, which can be in the folder of the task.
    const program = isAbsolute(name) ? name : findProgram(name);
    if (!program) continue;
    try {
      const child = Bun.spawn([program, ...args], {
        env: {
          ...process.env,
          RAHARNESS_TITLE: shownTitle,
          RAHARNESS_NOTE: shownText,
        },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        timeout: 10_000,
      });
      if ((await child.exited) === 0) return;
    } catch {
      // Not every computer has it, or a desktop.
    }
  }
}
