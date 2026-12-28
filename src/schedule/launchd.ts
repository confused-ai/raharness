import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  runSystem,
  type Start,
  type SystemScheduler,
} from "./system-scheduler";
import { calendarOf, type ClockTime, type When } from "./when";

const escaped = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const string = (text: string): string => `<string>${escaped(text)}</string>`;
const array = (items: string[]): string => `<array>${items.join("")}</array>`;
const dict = (entries: Record<string, string>): string =>
  `<dict>${Object.entries(entries)
    .map(([key, value]) => `\n<key>${escaped(key)}</key>${value}`)
    .join("")}\n</dict>`;

/** launchd wants one entry for each combination. */
function calendarEntries(when: ClockTime): string {
  const { minutes, hours, weekdays, day, month } = calendarOf(when);
  const integer = (key: string, value: number | undefined) =>
    value === undefined ? {} : { [key]: `<integer>${value}</integer>` };
  return array(
    (weekdays ?? [undefined]).flatMap((weekday) =>
      (hours ?? [undefined]).flatMap((hour) =>
        minutes.map((minute) =>
          dict({
            ...integer("Month", month),
            ...integer("Day", day),
            ...integer("Weekday", weekday),
            ...integer("Hour", hour),
            ...integer("Minute", minute),
          }),
        ),
      ),
    ),
  );
}

/** The file that tells macOS when to start what. */
export const launchdFile = (
  label: string,
  when: When,
  { command, folder, path, log }: Start,
): string => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
${dict({
  Label: string(label),
  ProgramArguments: array(command.map(string)),
  WorkingDirectory: string(folder),
  EnvironmentVariables: dict({ PATH: string(path) }),
  StandardErrorPath: string(log),
  ...(when.kind === "files"
    ? { WatchPaths: array([string(resolve(folder, when.folder))]) }
    : { StartCalendarInterval: calendarEntries(when) }),
  // At the next login, it catches up on what was missed. See `isDue`.
  RunAtLoad: "<true/>",
})}
</plist>
`;

/** Tasks as launch agents of macOS, which has them run while the user is logged in. */
export function launchd(agents: string, uid: number): SystemScheduler {
  const labelOf = (name: string): string => `raharness.${name}`;
  const fileOf = (name: string): string =>
    join(agents, `${labelOf(name)}.plist`);
  const targetOf = (name: string): string => `gui/${uid}/${labelOf(name)}`;
  const forget = (name: string) => rm(fileOf(name), { force: true });
  const unload = (name: string) =>
    // Fails if it is not loaded, which is just as well.
    runSystem("launchctl", "bootout", targetOf(name)).catch(() => undefined);
  return {
    add: async (name, when, start) => {
      await mkdir(agents, { recursive: true });
      // One that is finished stays loaded until the next login.
      await unload(name);
      await writeFile(fileOf(name), launchdFile(labelOf(name), when, start));
      try {
        await runSystem("launchctl", "bootstrap", `gui/${uid}`, fileOf(name));
      } catch (error) {
        await forget(name);
        throw error;
      }
    },
    remove: async (name) => {
      await unload(name);
      await forget(name);
    },
    // Unloading would stop it. Without the file it is gone after the next login.
    finish: forget,
    startNow: (name) => runSystem("launchctl", "kickstart", targetOf(name)),
  };
}
