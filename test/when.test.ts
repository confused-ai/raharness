import { expect, test } from "bun:test";
import { launchdFile } from "../src/schedule/launchd";
import { parseWhen } from "../src/schedule/parse-when";
import {
  onCalendar,
  systemdPath,
  systemdService,
  systemdTimer,
} from "../src/schedule/systemd";
import {
  describeTime,
  describeWhen,
  lastTime,
  nextTime,
  type ClockTime,
  type When,
} from "../src/schedule/when";

/** A Wednesday. */
const NOW = new Date(2030, 0, 16, 10, 20, 30).getTime();
const at = (day: number, hour: number, minute = 0, month = 0): number =>
  new Date(2030, month, day, hour, minute).getTime();

const everyDay: When = {
  kind: "days",
  days: [0, 1, 2, 3, 4, 5, 6],
  hour: 8,
  minute: 0,
};

test("reads times as people write them, and what follows is the task", () => {
  const cases: [string, string, string][] = [
    [
      "every day at 8:00 sum up the news",
      "every day at 8:00",
      "sum up the news",
    ],
    ["Every morning, sum up my email", "every day at 8:00", "sum up my email"],
    ["every evening at 9pm: tidy", "every day at 21:00", "tidy"],
    ["daily at noon eat", "every day at 12:00", "eat"],
    ["every weekday at 9am 3 ideas", "every weekday at 9:00", "3 ideas"],
    ["every weekend at 10:30 x", "every weekend day at 10:30", "x"],
    [
      "every Monday and Thursday at 17:30 write the report",
      "every Monday and Thursday at 17:30",
      "write the report",
    ],
    [
      "every mon, wed, fri 7:05 x",
      "every Monday and Wednesday and Friday at 7:05",
      "x",
    ],
    [
      "every month on the 1st at 9:00 pay",
      "every month on day 1 at 9:00",
      "pay",
    ],
    ["every 30 minutes check", "every 30 minutes", "check"],
    ["every hour check", "every hour", "check"],
    ["every 60 min check", "every hour", "check"],
    ["every 2 hours /my-skill now", "every 2 hours", "/my-skill now"],
    ["tomorrow at 9:00 call", "once, tomorrow at 9:00", "call"],
    ["at 9:00 call", "once, tomorrow at 9:00", "call"],
    ["at 11:00 call", "once, today at 11:00", "call"],
    ["in 20 minutes call", "once, today at 10:41", "call"],
    [
      "on 2030-01-31 at 9:00 call",
      "once, on Thursday, 2030-01-31 at 9:00",
      "call",
    ],
  ];
  for (const [text, when, task] of cases) {
    const read = parseWhen(text, NOW);
    expect([text, describeWhen(read.when, NOW), read.task]).toEqual([
      text,
      when,
      task,
    ]);
  }
});

test("says what to write instead of a time that cannot be used", () => {
  for (const [text, problem] of [
    ["sum up the news", "Start with the time"],
    ["every day sum up the news", "at what time"],
    ["every 7 minutes x", "every 5, 10, 15"],
    ["every 1 minute x", "every 5, 10, 15"],
    ["every day at 25:00 x", "no such time"],
    ["every day at 13pm x", "no such time"],
    ["today at 8:00 x", "has passed"],
    ["on 2030-02-30 at 8:00 x", "no such day"],
    ["every month on the 31st at 8:00 x", "from 1 to 28"],
  ])
    expect(() => parseWhen(text, NOW), text).toThrow(problem);
});

test("knows the last and the next time", () => {
  expect(lastTime(everyDay, NOW)).toBe(at(16, 8));
  expect(nextTime(everyDay, NOW)).toBe(at(17, 8));
  // The minute itself has come, so it is the last one, not the next.
  expect(lastTime(everyDay, at(16, 8))).toBe(at(16, 8));
  expect(nextTime(everyDay, at(16, 8))).toBe(at(17, 8));

  const mondays: When = { ...everyDay, days: [1] };
  expect(lastTime(mondays, NOW)).toBe(at(14, 8));
  expect(nextTime(mondays, NOW)).toBe(at(21, 8));

  const monthly: When = { kind: "month", day: 1, hour: 9, minute: 5 };
  expect(lastTime(monthly, NOW)).toBe(at(1, 9, 5));
  expect(nextTime(monthly, NOW)).toBe(at(1, 9, 5, 1));

  const steps: When = { kind: "minutes", every: 15 };
  expect(lastTime(steps, NOW)).toBe(at(16, 10, 15));
  expect(nextTime(steps, NOW)).toBe(at(16, 10, 30));

  const once: When = { kind: "once", at: at(16, 12) };
  expect(lastTime(once, NOW)).toBeUndefined();
  expect(nextTime(once, NOW)).toBe(at(16, 12));
  expect(describeTime(at(15, 7), NOW)).toBe("yesterday at 7:00");
});

const start = {
  command: ["/opt/my programs/raharness", "--run", 'a "b" & <c> $HOME 100%'],
  folder: "/home/me/R&D 100%",
  path: "/usr/bin:/bin",
  log: "/home/me/x.log",
};

test.skipIf(process.platform !== "darwin")(
  "writes a file that launchd can read",
  async () => {
    const when = parseWhen("every Monday and Thursday at 17:30 x").when;
    const plutil = Bun.spawn(["plutil", "-convert", "json", "-o", "-", "-"], {
      stdin: new Blob([launchdFile("raharness.x", when, start)]),
    });
    expect(await new Response(plutil.stdout).json()).toEqual({
      Label: "raharness.x",
      ProgramArguments: start.command,
      WorkingDirectory: start.folder,
      EnvironmentVariables: { PATH: start.path },
      StandardErrorPath: start.log,
      RunAtLoad: true,
      StartCalendarInterval: [
        { Weekday: 1, Hour: 17, Minute: 30 },
        { Weekday: 4, Hour: 17, Minute: 30 },
      ],
    });
  },
);

test("writes files that systemd can read", () => {
  const calendar = (text: string) =>
    onCalendar(parseWhen(text, NOW).when as ClockTime);
  expect(calendar("every day at 8:00")).toBe("*-*-* 08:00:00");
  expect(calendar("every weekday at 8:00")).toBe(
    "Mon,Tue,Wed,Thu,Fri *-*-* 08:00:00",
  );
  expect(calendar("every month on the 3rd at 8:00")).toBe("*-*-03 08:00:00");
  expect(calendar("every 30 minutes")).toBe("*-*-* *:00,30:00");
  expect(calendar("every 12 hours")).toBe("*-*-* 00,12:00:00");
  expect(calendar("tomorrow at 9:05")).toBe("2030-01-17 09:05:00");
  expect(systemdTimer(everyDay)).toContain("Persistent=true");

  const service = systemdService(start);
  expect(service).toContain("WorkingDirectory=/home/me/R&D 100%%\n");
  expect(service).toContain(
    'ExecStart="/opt/my programs/raharness" "--run" "a \\"b\\" & <c> $$HOME 100%%"\n',
  );
});

test("reads what to wait for", () => {
  const read = (text: string) => parseWhen(text, NOW);
  expect(read("when a new file arrives in My Inbox: sort it: by date")).toEqual(
    {
      when: { kind: "files", folder: "My Inbox" },
      task: "sort it: by date",
    },
  );
  expect(read('whenever new files appear in "a:b": x').when).toEqual({
    kind: "files",
    folder: "a:b",
  });
  for (const text of [
    "when a file is added",
    "when a new file arrives in this folder",
  ])
    expect(read(text)).toEqual({
      when: { kind: "files", folder: "." },
      task: "",
    });
  // Nobody could say where the name of the folder ends.
  expect(() => read("when files change sort them")).toThrow("Write a colon");
  const when: When = { kind: "files", folder: "in" };
  expect(describeWhen(when)).toBe("when a new file arrives in in");
  expect([nextTime(when), lastTime(when)]).toEqual([undefined, undefined]);
});

test("has the system watch a folder", () => {
  const when: When = { kind: "files", folder: "in" };
  const file = launchdFile("raharness.x", when, start);
  expect(file).toContain(
    "<key>WatchPaths</key><array><string>/home/me/R&amp;D 100%/in</string></array>",
  );
  expect(file).not.toContain("StartCalendarInterval");
  expect(systemdPath("/home/me/R&D 100%/in")).toContain(
    "PathChanged=/home/me/R&D 100%%/in\n",
  );
  expect(systemdTimer(when)).toContain("OnStartupSec=60");
});
