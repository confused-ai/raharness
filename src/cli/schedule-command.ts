import { errorMessage } from "../errors";
import { withoutControls } from "../printable";
import { oneLine } from "../one-line";
import { parseWhen, WHEN_EXAMPLES } from "../schedule/parse-when";
import { isRunning, type Run, type Schedule } from "../schedule/schedules";
import { NOT_HERE, type TaskScheduler } from "../schedule/task-scheduler";
import { describeTime, describeWhen, nextTime } from "../schedule/when";
import type { Choice } from "./commands";
import type { View } from "./view";

const COMMAND = /^\/schedule(?:\s+([^]*))?$/i;
const ACTION = /^(run|allow|remove)(?:\s+(\S+))?$/i;
const MAX_TASK_CHARS = 100;
const MAX_ANSWER_CHARS = 300;
/** So long `/schedule <name>` still shows the answer of a task that is gone. */
const KEEP_ANSWER_MS = 24 * 60 * 60_000;

/** These can wait for the system or for the user. */
export const isScheduleCommand = (input: string): boolean =>
  COMMAND.test(input);

type Context = {
  tasks: TaskScheduler;
  view: Pick<View, "choose">;
  signal: AbortSignal;
  /** Commands of the harness itself have no answer to keep. */
  isCommand: (name: string) => boolean;
};

/** What the user has to know about a new task. */
export function describeNew({ name, when }: Schedule): string {
  const next = nextTime(when);
  return `Scheduled as ${name}: ${describeWhen(when)}${when.kind !== "once" && next ? `, the next time ${describeTime(next)}` : ""}.`;
}

function stateOf(run: Run | undefined): string {
  if (!run) return "has not run yet";
  if (isRunning(run)) return "is running now";
  const how =
    run.ended === undefined
      ? "was interrupted"
      : run.ok
        ? run.isQuiet
          ? "found nothing new"
          : "worked"
        : "did not work";
  return `${how}, ${describeTime(run.started)}`;
}

function refusedLine(name: string, tasks: TaskScheduler): string[] {
  const { schedules } = tasks.schedules.list();
  if (!schedules.some((each) => each.name === name)) return [];
  const refused = tasks.refused(name);
  return refused.length > 0
    ? [
        `It was not allowed to use: ${refused.map(({ label }) => label).join(", ")}. To allow it: /schedule allow ${name}`,
      ]
    : [];
}

function list(tasks: TaskScheduler): string {
  if (!tasks.isPossible) return NOT_HERE;
  const { schedules, problems } = tasks.schedules.list();
  const lines = schedules.flatMap((schedule) => {
    const { name, when, task } = schedule;
    const missed = tasks.missed(schedule);
    return [
      `${name} - ${describeWhen(when)}: ${oneLine(task, MAX_TASK_CHARS)}`,
      `  ${missed ?? stateOf(tasks.schedules.lastRun(name))}`,
    ];
  });
  if (schedules.length === 0)
    lines.push(
      `Nothing is scheduled. For example: /schedule every day at 8:00 summarize the news about AI\nOther times: ${WHEN_EXAMPLES}.`,
    );
  else
    lines.push(
      "/schedule <name> shows the last answer. Also: /schedule run, allow or remove <name>",
    );
  return [...lines, ...problems].join("\n");
}

function show(name: string, tasks: TaskScheduler): string {
  const schedule = tasks.schedules.get(name);
  const run = tasks.schedules.lastRun(name);
  const next = schedule && nextTime(schedule.when);
  const answer = run?.ended === undefined ? "" : withoutControls(run.said);
  const missed = schedule && tasks.missed(schedule);
  return [
    schedule
      ? `${name} - ${describeWhen(schedule.when)}, in ${schedule.folder}\n${schedule.task}`
      : `${name}\n${run?.task}`,
    ...(next ? [`Next: ${describeTime(next)}`] : []),
    ...(schedule?.allowed.length
      ? [
          `May use without asking: ${schedule.allowed.map(({ label }) => label).join(", ")}`,
        ]
      : []),
    `Last run: ${stateOf(run)}`,
    ...(missed ? [missed] : []),
    ...(answer ? ["", answer, ""] : []),
    ...(run?.told
      ? [
          `The last answer before that, ${describeTime(run.told.at)}:`,
          "",
          withoutControls(run.told.text),
          "",
        ]
      : []),
    ...(run?.noted
      ? [
          `Its own note, ${describeTime(run.noted.at)}: ${oneLine(withoutControls(run.noted.text), MAX_ANSWER_CHARS)}`,
        ]
      : []),
    ...(run?.problems ?? []).map(withoutControls),
    ...refusedLine(name, tasks),
    ...(run?.conversation
      ? [`To go on with it, in its folder: /resume ${run.conversation}`]
      : []),
  ].join("\n");
}

async function allow(
  name: string,
  { tasks, view, signal }: Context,
): Promise<string> {
  const refused = tasks.refused(name);
  if (refused.length === 0)
    return `${name} was not refused anything that you could allow.`;
  const labels = refused.map(({ label }) => label).join(", ");
  const answer = await view.choose(
    `Let ${name} use this from now on, without asking and while nobody looks? ${labels}`,
    ["Yes, always", "No"],
    signal,
  );
  if (answer?.choice !== 0) return "Nothing was changed.";
  tasks.allow(name, refused);
  return `Allowed. To see whether it works now: /schedule run ${name}`;
}

async function remove(name: string, { tasks }: Context): Promise<string> {
  await tasks.remove(name);
  return `Removed ${name}. Its conversations are kept.`;
}

async function runNow(name: string, { tasks }: Context): Promise<string> {
  await tasks.runNow(name);
  return `Started ${name}, as it runs by itself. Its answer is in /schedule ${name} when it is done.`;
}

const ACTIONS = { run: runNow, allow, remove };

async function add(
  text: string,
  { tasks, isCommand }: Context,
): Promise<string> {
  const { when, task } = parseWhen(text);
  if (when.kind === "files" && !task)
    throw new Error("Write a colon after the folder, and then what to do.");
  if (task.startsWith("/") && isCommand(task.split(/\s/)[0].toLowerCase()))
    throw new Error("Commands of the harness itself cannot be scheduled.");
  const schedule = await tasks.add(when, task);
  return `${describeNew(schedule)}\nIt runs in this folder, also when Raharness is closed. The answer appears here, or when you next open Raharness. Nobody can approve anything then, so to see whether it works: /schedule run ${schedule.name}`;
}

export async function scheduleCommand(
  input: string,
  context: Context,
): Promise<string> {
  const { tasks, signal } = context;
  const text = (COMMAND.exec(input)?.[1] ?? "").trim();
  try {
    if (!text) return list(tasks);
    const name = text.toLowerCase();
    const known = [
      ...tasks.schedules.taskNames(),
      ...tasks.schedules.runs().map((each) => each.name),
    ];
    if (known.includes(name)) return show(name, tasks);
    const [, action, argument = ""] = ACTION.exec(text) ?? [];
    if (!action) return await add(text, context);
    const chosen = argument.toLowerCase();
    if (!known.includes(chosen))
      return known.length > 0
        ? `Say which one: ${known.join(", ")}`
        : "Nothing is scheduled.";
    return await ACTIONS[action.toLowerCase() as keyof typeof ACTIONS](
      chosen,
      context,
    );
  } catch (error) {
    return signal.aborted ? "Stopped." : errorMessage(error);
  }
}

/** For the command menu. */
export function scheduleChoices({ schedules }: TaskScheduler): Choice[] {
  const choices = schedules.list().schedules.map(({ name, when, task }) => ({
    value: name,
    description: `${describeWhen(when)}: ${oneLine(task, MAX_TASK_CHARS)}`,
  }));
  return choices.length > 0
    ? [
        {
          value: "",
          label: "all",
          description: "list them, with how they went",
        },
        ...choices,
      ]
    : [];
}

/** What one open window has told since it was opened. */
export type Told = { since: number; runs: Set<string> };

/**
 * What ran since the last time. Each answer is told once, but in every window that
 * was open then: the user may look at any of them. Those of tasks that are gone
 * are forgotten after a day.
 */
export function newAnswers(
  tasks: TaskScheduler,
  told: Told = { since: Infinity, runs: new Set() },
): string | undefined {
  const { schedules } = tasks;
  const isNewHere = ({ name, started, ended = 0, isQuiet }: Run): boolean =>
    !isQuiet && ended >= told.since && !told.runs.has(`${name} ${started}`);
  const lines = schedules.runs().flatMap((run) => {
    if (isRunning(run)) return [];
    const { name, isSeen, isQuiet, told: earlier } = run;
    if (isSeen && !isNewHere(run)) {
      const isOld = Date.now() - run.started > KEEP_ANSWER_MS;
      if (isOld && !schedules.taskNames().includes(name))
        schedules.removeRun(name);
      return [];
    }
    if (!isSeen) schedules.saveRun({ ...run, isSeen: true });
    told.runs.add(`${name} ${run.started}`);
    const said = isQuiet ? (earlier?.text ?? "") : run.said;
    const answer = oneLine(withoutControls(said), MAX_ANSWER_CHARS);
    const before =
      isQuiet && earlier
        ? `, and before that, ${describeTime(earlier.at)}`
        : "";
    return [
      `${name} ${stateOf(run)}${before}${answer ? `: ${answer}` : ""}`,
      ...refusedLine(name, tasks).map((line) => `  ${line}`),
    ];
  });
  return lines.length > 0
    ? [
        "Your scheduled tasks:",
        ...lines,
        "/schedule <name> shows a whole answer.",
      ].join("\n")
    : undefined;
}
