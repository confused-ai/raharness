import { whenSchema, type When } from "./when";

export const WHEN_EXAMPLES =
  '"every day at 8:00", "every weekday at 9am", "every Monday and Thursday at 17:30", "every month on the 1st at 9:00", "every 30 minutes", "every 2 hours", "tomorrow at 9:00", "on 2030-01-31 at 9:00", "in 20 minutes" or "when a new file arrives in Downloads:"';

const NAMES_OF_DAYS =
  "sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?";
const DAY_STARTS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

const DAYS = new RegExp(
  `^(?:every|each)\\s+(day|weekday|weekend|morning|evening|(?:${NAMES_OF_DAYS})s?(?:(?:\\s*,\\s*|\\s+)(?:and\\s+)?(?:${NAMES_OF_DAYS})s?)*)(?![\\w-])|^daily\\b`,
  "i",
);
const STEPS =
  /^(?:every|each)\s+(?:(\d+)\s*)?(minutes?|mins?|hours?|hrs?)(?![\w-])/i;
const MONTH =
  /^(?:(?:every|each)\s+month|monthly)\s+on\s+(?:the\s+|day\s+)?(\d{1,2})(?:st|nd|rd|th)?(?![\w:-])/i;
const DATE = /^(?:on\s+)?(\d{4})-(\d{2})-(\d{2})(?!\d)/i;
const NEAR_DAY = /^(today|tomorrow)\b/i;
const PAUSE = /^in\s+(\d+)\s*(minutes?|mins?|hours?|hrs?|days?)(?![\w-])/i;
/** The colon shows where the name of the folder ends. */
const FILES =
  /^when(?:ever)?\s+(?:a\s+|an\s+)?(?:new\s+)?files?\s+(?:arrives?|appears?|comes?|(?:is|are)\s+(?:added|new))\b(?:\s+in\s+(?:"([^"]+)"|([^:]+?)))?\s*(?::|$)/i;
/** A number alone can belong to the task, so it needs an "at". */
const TIME =
  /^[\s,]*(?:at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?|(\d{1,2}):(\d{2})\s*(am|pm)?|(\d{1,2})\s*(am|pm)|(?:at\s+)?(noon|midnight))(?![\w-]|:\d)/i;

/** Without a time of their own, these mean the usual one. */
const USUAL: Record<string, Clock> = {
  morning: { hour: 8, minute: 0 },
  evening: { hour: 18, minute: 0 },
};

type Clock = { hour: number; minute: number };
/** What was read, and what follows it. */
type Read<T> = { value: T; rest: string };

const after = (text: string, [found]: RegExpExecArray): string =>
  text.slice(found.length);

function readClock(text: string): Read<Clock> | undefined {
  const found = TIME.exec(text);
  if (!found) return undefined;
  const rest = after(text, found);
  const word = found[9]?.toLowerCase();
  if (word)
    return { value: { hour: word === "noon" ? 12 : 0, minute: 0 }, rest };
  const given = Number(found[1] ?? found[4] ?? found[7]);
  const minute = Number(found[2] ?? found[5] ?? 0);
  const half = (found[3] ?? found[6] ?? found[8])?.toLowerCase();
  if (minute > 59 || given > 23 || (half && (given < 1 || given > 12)))
    throw new Error(`There is no such time:${found[0]}`);
  const hour = half ? (given % 12) + (half === "pm" ? 12 : 0) : given;
  return { value: { hour, minute }, rest };
}

function clockAfter(text: string, usual?: Clock): Read<Clock> {
  const read = readClock(text);
  if (read) return read;
  if (usual) return { value: usual, rest: text };
  throw new Error('Say at what time, for example "at 8:00".');
}

function daysIn(words: string): number[] {
  const text = words.toLowerCase();
  if (["day", "morning", "evening"].includes(text))
    return [0, 1, 2, 3, 4, 5, 6];
  if (text === "weekday") return [1, 2, 3, 4, 5];
  if (text === "weekend") return [6, 0];
  const named = text
    .split(/[\s,]+/)
    .map((word) => DAY_STARTS.indexOf(word.slice(0, 3)))
    .filter((day) => day >= 0);
  return [...new Set(named)];
}

/** Throws if the time has passed, as it would never come. */
function once(date: Date, now: number): When {
  if (date.getTime() <= now) throw new Error("That time has passed.");
  return { kind: "once", at: date.getTime() };
}

function readSteps(text: string, found: RegExpExecArray): Read<When> {
  const every = Number(found[1] ?? 1);
  const kind = /^m/i.test(found[2]) ? "minutes" : "hours";
  // "every 60 minutes" is every hour.
  const when =
    kind === "minutes" && every >= 60 && every % 60 === 0
      ? { kind: "hours", every: every / 60 }
      : { kind, every };
  const { data } = whenSchema.safeParse(when);
  if (!data)
    throw new Error(
      "A task can run every 5, 10, 15, 20 or 30 minutes, or every 1, 2, 3, 4, 6, 8 or 12 hours.",
    );
  return { value: data, rest: after(text, found) };
}

function readMonth(text: string, found: RegExpExecArray): Read<When> {
  const { value, rest } = clockAfter(after(text, found));
  const { data } = whenSchema.safeParse({
    kind: "month",
    day: Number(found[1]),
    ...value,
  });
  if (!data) throw new Error("Choose a day from 1 to 28: every month has it.");
  return { value: data, rest };
}

function readDate(
  text: string,
  found: RegExpExecArray,
  now: number,
): Read<When> {
  const { value, rest } = clockAfter(after(text, found));
  const [year, month, day] = found.slice(1).map(Number);
  const date = new Date(year, month - 1, day, value.hour, value.minute);
  if (date.getMonth() !== month - 1 || date.getDate() !== day)
    throw new Error(`There is no such day: ${found[0]}`);
  return { value: once(date, now), rest };
}

function readPause(
  text: string,
  found: RegExpExecArray,
  now: number,
): Read<When> {
  const unit = found[2][0].toLowerCase();
  const minutes =
    Number(found[1]) * (unit === "m" ? 1 : unit === "h" ? 60 : 1_440);
  if (minutes < 1 || minutes > 366 * 1_440)
    throw new Error("Choose a time from one minute to one year from now.");
  const at = new Date(now + minutes * 60_000);
  // The system starts tasks at full minutes.
  if (at.getSeconds() > 0 || at.getMilliseconds() > 0)
    at.setMinutes(at.getMinutes() + 1, 0, 0);
  return { value: once(at, now), rest: after(text, found) };
}

function readFiles(text: string, found: RegExpExecArray): Read<When> {
  const folder = (found[1] ?? found[2] ?? ".").trim();
  const isHere = /^(?:this|the current) folder$/i.test(folder);
  return {
    value: { kind: "files", folder: isHere ? "." : folder },
    rest: after(text, found),
  };
}

function onDay(now: number, offset: number, { hour, minute }: Clock): Date {
  const date = new Date(now);
  date.setDate(date.getDate() + offset);
  date.setHours(hour, minute, 0, 0);
  return date;
}

function read(text: string, now: number): Read<When> | undefined {
  let found = STEPS.exec(text);
  if (found) return readSteps(text, found);
  found = MONTH.exec(text);
  if (found) return readMonth(text, found);
  found = DAYS.exec(text);
  if (found) {
    const words = (found[1] ?? "day").toLowerCase();
    const { value, rest } = clockAfter(after(text, found), USUAL[words]);
    return { value: { kind: "days", days: daysIn(words), ...value }, rest };
  }
  found = DATE.exec(text);
  if (found) return readDate(text, found, now);
  found = PAUSE.exec(text);
  if (found) return readPause(text, found, now);
  found = NEAR_DAY.exec(text);
  if (found) {
    const { value, rest } = clockAfter(after(text, found));
    const offset = found[1].toLowerCase() === "tomorrow" ? 1 : 0;
    return { value: once(onDay(now, offset, value), now), rest };
  }
  found = FILES.exec(text);
  if (found) return readFiles(text, found);
  if (/^when(?:ever)?\b[^:]*\bfiles?\b/i.test(text))
    throw new Error(
      'Write a colon after the folder, for example "when a new file arrives in Downloads: say what it is".',
    );
  const time = /^at\s/i.test(text) ? readClock(text) : undefined;
  if (!time) return undefined;
  const today = onDay(now, 0, time.value);
  const next = today.getTime() > now ? today : onDay(now, 1, time.value);
  return { value: once(next, now), rest: time.rest };
}

/**
 * Reads a time at the start of a text, such as "every day at 8:00". What
 * follows is the task. Throws, with what to write instead, if it cannot be used.
 */
export function parseWhen(
  text: string,
  now = Date.now(),
): { when: When; task: string } {
  const found = read(text.trim(), now);
  if (!found)
    throw new Error(
      `Start with the time, or what to wait for, for example ${WHEN_EXAMPLES}.`,
    );
  return {
    when: found.value,
    task: found.rest.replace(/^[\s,:;.-]+/, "").trim(),
  };
}
