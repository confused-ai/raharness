import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  runSystem,
  type Start,
  type SystemScheduler,
} from "./system-scheduler";
import { calendarOf, type ClockTime, type When } from "./when";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const twoDigits = (values: number[]): string =>
  values.map((value) => String(value).padStart(2, "0")).join(",");

/** Such as "Mon,Tue *-*-* 08:00:00". */
export function onCalendar(when: ClockTime): string {
  const { minutes, hours, weekdays, day, month, year } = calendarOf(when);
  const days = weekdays?.map((weekday) => DAYS[weekday]).join(",");
  const date = [
    year ?? "*",
    month ? twoDigits([month]) : "*",
    day ? twoDigits([day]) : "*",
  ].join("-");
  const time = `${hours ? twoDigits(hours) : "*"}:${twoDigits(minutes)}:00`;
  return [days, date, time].filter(Boolean).join(" ");
}

/** `%` and `$` stand for something else in these files. */
const plain = (text: string): string => text.replaceAll("%", "%%");
const quoted = (text: string): string =>
  `"${plain(text).replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
const argument = (text: string): string => quoted(text).replaceAll("$", "$$$$");

export const systemdService = ({
  command,
  folder,
  path,
}: Start): string => `[Unit]
Description=A scheduled task of Raharness
# Otherwise a folder in which much changes at once ends the task for good.
StartLimitIntervalSec=0

[Service]
Type=oneshot
WorkingDirectory=${plain(folder)}
Environment=${quoted(`PATH=${path}`)}
ExecStart=${command.map(argument).join(" ")}
`;

export const systemdTimer = (when: When): string => `[Unit]
Description=Starts a scheduled task of Raharness

[Timer]
${
  when.kind === "files"
    ? // Looks after login for what has arrived meanwhile.
      "OnStartupSec=60"
    : `OnCalendar=${onCalendar(when)}\nPersistent=true`
}

[Install]
WantedBy=timers.target
`;

export const systemdPath = (folder: string): string => `[Unit]
Description=Starts a task of Raharness when files arrive

[Path]
PathChanged=${plain(folder)}

[Install]
WantedBy=default.target
`;

const systemctl = (...args: string[]) =>
  runSystem("systemctl", "--user", ...args);

/** Tasks as timers of the user's own systemd, on Linux. */
export function systemd(units: string): SystemScheduler {
  const unitOf = (name: string): string => `raharness-${name}`;
  const forget = async (name: string): Promise<void> => {
    for (const ending of ["service", "timer", "path"])
      await rm(join(units, `${unitOf(name)}.${ending}`), { force: true });
    await systemctl("daemon-reload").catch(() => undefined);
  };
  /** What starts the task. */
  const stopStarters = async (name: string): Promise<void> => {
    for (const ending of ["timer", "path"])
      // Fails if it is not there, which is just as well.
      await systemctl("disable", "--now", `${unitOf(name)}.${ending}`).catch(
        () => undefined,
      );
  };
  return {
    add: async (name, when, start) => {
      if (/[\r\n]/.test([start.folder, start.path, ...start.command].join()))
        throw new Error("The name of the folder has a line break.");
      const unit = join(units, unitOf(name));
      await mkdir(units, { recursive: true });
      await writeFile(`${unit}.service`, systemdService(start));
      await writeFile(`${unit}.timer`, systemdTimer(when));
      if (when.kind === "files")
        await writeFile(
          `${unit}.path`,
          systemdPath(resolve(start.folder, when.folder)),
        );
      try {
        await systemctl("daemon-reload");
        await systemctl("enable", "--now", `${unitOf(name)}.timer`);
        if (when.kind === "files")
          await systemctl("enable", "--now", `${unitOf(name)}.path`);
      } catch (error) {
        await stopStarters(name);
        await forget(name);
        throw error;
      }
    },
    remove: async (name) => {
      await stopStarters(name);
      await systemctl("stop", `${unitOf(name)}.service`).catch(() => undefined);
      await forget(name);
    },
    finish: async (name) => {
      await stopStarters(name);
      await forget(name);
    },
    startNow: (name) =>
      systemctl("start", "--no-block", `${unitOf(name)}.service`),
  };
}
