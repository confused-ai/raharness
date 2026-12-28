import { z } from "zod";

const MINUTE_MS = 60_000;
/** Longer than the longest pause between two runs, which is a month. */
const SEARCHED_MINUTES = 32 * 24 * 60;

/** They must divide an hour or a day, so that the pauses are all the same. */
const MINUTE_STEPS = [5, 10, 15, 20, 30];
const HOUR_STEPS = [1, 2, 3, 4, 6, 8, 12];
/** Every month has these days. */
const LAST_DAY = 28;

const DAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const WEEKDAYS = [1, 2, 3, 4, 5];
const WEEKEND = [0, 6];

const hour = z.int().min(0).max(23);
const minute = z.int().min(0).max(59);

export const whenSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("minutes"), every: z.literal(MINUTE_STEPS) }),
  z.object({ kind: z.literal("hours"), every: z.literal(HOUR_STEPS) }),
  z.object({
    kind: z.literal("days"),
    /** 0 is Sunday. */
    days: z.int().min(0).max(6).array().min(1),
    hour,
    minute,
  }),
  z.object({
    kind: z.literal("month"),
    day: z.int().min(1).max(LAST_DAY),
    hour,
    minute,
  }),
  z.object({ kind: z.literal("once"), at: z.number() }),
  /** Whenever a new file is in a folder, named as seen from the task's own. */
  z.object({ kind: z.literal("files"), folder: z.string().min(1) }),
]);

/** When a task runs, in the time of this computer. */
export type When = z.output<typeof whenSchema>;
/** One that the clock decides. */
export type ClockTime = Exclude<When, { kind: "files" }>;

/** The same in the way of the system's schedulers. What is not set can be anything. */
export type Calendar = {
  minutes: number[];
  hours?: number[];
  /** 0 is Sunday. */
  weekdays?: number[];
  day?: number;
  /** 1 is January. */
  month?: number;
  year?: number;
};

const steps = (every: number, end: number): number[] =>
  Array.from({ length: end / every }, (_, index) => index * every);

export function calendarOf(when: ClockTime): Calendar {
  switch (when.kind) {
    case "minutes":
      return { minutes: steps(when.every, 60) };
    case "hours":
      return {
        minutes: [0],
        hours: when.every === 1 ? undefined : steps(when.every, 24),
      };
    case "days":
      return {
        minutes: [when.minute],
        hours: [when.hour],
        weekdays: when.days.length === 7 ? undefined : when.days,
      };
    case "month":
      return { minutes: [when.minute], hours: [when.hour], day: when.day };
    case "once": {
      const at = new Date(when.at);
      return {
        minutes: [at.getMinutes()],
        hours: [at.getHours()],
        day: at.getDate(),
        month: at.getMonth() + 1,
        year: at.getFullYear(),
      };
    }
  }
}

function fits(time: Date, calendar: Calendar): boolean {
  const { minutes, hours, weekdays, day } = calendar;
  return (
    minutes.includes(time.getMinutes()) &&
    (hours?.includes(time.getHours()) ?? true) &&
    (weekdays?.includes(time.getDay()) ?? true) &&
    (day === undefined || day === time.getDate())
  );
}

function search(
  when: ClockTime,
  from: number,
  step: number,
): number | undefined {
  const calendar = calendarOf(when);
  for (let count = 0; count < SEARCHED_MINUTES; count++) {
    const time = from + count * step;
    if (fits(new Date(time), calendar)) return time;
  }
  return undefined;
}

const startOfMinute = (time: number): number =>
  Math.floor(time / MINUTE_MS) * MINUTE_MS;

/** The last time at which it should have run. */
export function lastTime(when: When, now = Date.now()): number | undefined {
  if (when.kind === "files") return undefined;
  if (when.kind === "once") return when.at <= now ? when.at : undefined;
  return search(when, startOfMinute(now), -MINUTE_MS);
}

export function nextTime(when: When, now = Date.now()): number | undefined {
  if (when.kind === "files") return undefined;
  if (when.kind === "once") return when.at > now ? when.at : undefined;
  return search(when, startOfMinute(now) + MINUTE_MS, MINUTE_MS);
}

const pad = (value: number): string => String(value).padStart(2, "0");
const clock = (hour: number, minute: number): string =>
  `${hour}:${pad(minute)}`;

const isSame = (some: number[], others: number[]): boolean =>
  some.length === others.length && others.every((each) => some.includes(each));

function describeDays(days: number[]): string {
  if (isSame(days, EVERY_DAY)) return "every day";
  if (isSame(days, WEEKDAYS)) return "every weekday";
  if (isSame(days, WEEKEND)) return "every weekend day";
  return `every ${days.map((day) => DAYS[day]).join(" and ")}`;
}

/** "today at 8:00", "tomorrow at 8:00", or with the date. */
export function describeTime(time: number, now = Date.now()): string {
  const date = new Date(time);
  const dayOf = (offset: number): string => {
    const day = new Date(now);
    day.setDate(day.getDate() + offset);
    return day.toDateString();
  };
  const names = { today: 0, tomorrow: 1, yesterday: -1 };
  const name =
    Object.entries(names).find(
      ([, offset]) => dayOf(offset) === date.toDateString(),
    )?.[0] ??
    `on ${DAYS[date.getDay()]}, ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${name} at ${clock(date.getHours(), date.getMinutes())}`;
}

export function describeWhen(when: When, now = Date.now()): string {
  switch (when.kind) {
    case "minutes":
      return `every ${when.every} minutes`;
    case "hours":
      return when.every === 1 ? "every hour" : `every ${when.every} hours`;
    case "days":
      return `${describeDays(when.days)} at ${clock(when.hour, when.minute)}`;
    case "month":
      return `every month on day ${when.day} at ${clock(when.hour, when.minute)}`;
    case "once":
      return `once, ${describeTime(when.at, now)}`;
    case "files":
      return `when a new file arrives${when.folder === "." ? "" : ` in ${when.folder}`}`;
  }
}
