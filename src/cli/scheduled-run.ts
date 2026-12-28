import { truncateSync } from "node:fs";
import { join, relative } from "node:path";
import { errorMessage } from "../errors";
import { scheduledCommand } from "../installed";
import { schedulesFolder } from "../paths";
import { hideSecrets } from "../secrets";
import { newestFile, settled, type Arrivals } from "../schedule/arrivals";
import { tellPhone } from "../phone/phone";
import { notify } from "../schedule/notify";
import {
  readNothingNew,
  rememberedFrom,
  scheduledRunNote,
} from "../schedule/run-note";
import {
  isRunning,
  isScheduleName,
  Schedules,
  type Run,
  type Schedule,
} from "../schedule/schedules";
import { systemScheduler } from "../schedule/system";
import { arrivalsFor, failedRun, isDue } from "../schedule/task-scheduler";
import { runCli } from "./app";
import { ScheduledView } from "./scheduled-view";
import { GOAL_MISSED } from "./unattended-view";

const MAX_RUN_MS = 30 * 60_000;
/** The rest is in the conversation. */
const MAX_SAID_CHARS = 8_000;
const MAX_NOTED_CHARS = 4_000;
/** The others are for the next run, which follows at once. */
const MAX_FILES = 50;
const TOO_OFTEN =
  "New files came more than 20 times in an hour, so this task pauses. It goes on with them when the next file comes later. If the task makes these files itself, have it put them in another folder.";

/**
 * Whether there is nothing to tell. What was refused or went wrong is always
 * told, whatever the agent says about it.
 */
function quietRun(
  { reply = "", isOk, problems, refused }: ScheduledView,
  last: Run | undefined,
): Partial<Run> | undefined {
  if (!isOk || problems.length > 0 || refused.length > 0) return undefined;
  const noted = readNothingNew(reply);
  if (noted === undefined) return undefined;
  return {
    said: "",
    isQuiet: true,
    // What came before may still wait for the user to open the harness.
    isSeen: !last?.ok || last.isSeen,
    ...(noted && {
      noted: {
        at: Date.now(),
        text: noted.slice(0, MAX_NOTED_CHARS).toWellFormed(),
      },
    }),
  };
}

const cut = (text: string): string =>
  text.length > MAX_SAID_CHARS
    ? `${text.slice(0, MAX_SAID_CHARS).toWellFormed()}\n[The rest is in the conversation.]`
    : text;

/**
 * The new files that a run is for. If the user started it, there may be none:
 * then it takes those of the last run again, or the newest file, to try it out.
 */
async function filesFor(
  arrivals: Arrivals,
  last: Run | undefined,
  isAskedFor: boolean,
): Promise<string[]> {
  const found = await settled(arrivals.folder, arrivals.find());
  if (found.length > 0 || !isAskedFor) return found.slice(0, MAX_FILES);
  const again = await settled(arrivals.folder, last?.files ?? [], 0);
  return again.length > 0 ? again : newestFile(arrivals.folder);
}

/** On the desktop, and the whole of it on the user's phone if there is one. */
async function tell(title: string, text: string): Promise<void> {
  await Promise.all([
    notify(title, hideSecrets(text)),
    tellPhone(`${title}\n\n${text}`),
  ]);
}

/** Says why a task cannot start, but only once: each new file tries it again. */
async function cannotStart(
  schedule: Schedule,
  last: Run | undefined,
  schedules: Schedules,
  why: string,
): Promise<void> {
  if (last?.said === why) return;
  schedules.saveRun(failedRun(schedule, Date.now(), why));
  await tell(`Raharness: ${schedule.name} did not start`, why);
}

/** What came while the task ran did not start it, so it is started again. */
async function goOn(name: string, arrivals: Arrivals): Promise<void> {
  if (arrivals.find().length === 0) return;
  const next = Bun.spawn(scheduledCommand(name), {
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  });
  await next.exited;
}

/**
 * Started by the system for one task. It is also started at login and at other
 * times when nothing is to be done; then it ends at once.
 */
export async function runScheduled(name = ""): Promise<void> {
  if (!isScheduleName(name)) throw new Error("There is no such task.");
  const schedules = new Schedules(schedulesFolder());
  const schedule = schedules.get(name);
  const last = schedules.lastRun(name);
  if (!schedule || (last && isRunning(last))) return;
  const isWanted = isDue(schedule, last);
  const arrivals = arrivalsFor(schedule, schedules);
  if (!isWanted && !arrivals) return;
  let names: string[] | undefined;
  try {
    names = arrivals && (await filesFor(arrivals, last, isWanted));
    if (names?.length === 0 && !isWanted) return;
    if (arrivals && !arrivals.mayStart() && !isWanted)
      throw new Error(TOO_OFTEN);
  } catch (error) {
    return cannotStart(schedule, last, schedules, errorMessage(error));
  }
  // First, so that a run that crashes is not started for them again and again.
  arrivals?.add(names ?? []);

  const started = Date.now();
  const { task, when, allowed, requested = 0 } = schedule;
  const isRepeated = when.kind !== "once";
  const isAskedFor = requested > (last?.started ?? 0);
  const remembered =
    isRepeated && last?.task === task ? rememberedFrom(last) : {};
  const running: Run = {
    ...failedRun(schedule, started, ""),
    ...remembered,
    files: names,
    ended: undefined,
  };
  schedules.saveRun(running);
  let view: ScheduledView | undefined;
  let run: Run;
  const timer = setTimeout(
    () => view?.stop(`Stopped after ${MAX_RUN_MS / 60_000} minutes.`),
    MAX_RUN_MS,
  );
  try {
    const conversation = await runCli({
      createView: (controls) =>
        (view = new ScheduledView(task, controls, undefined, arrivals)),
      note: scheduledRunNote(
        isRepeated,
        remembered,
        arrivals &&
          names?.map((file) =>
            relative(schedule.folder, join(arrivals.folder, file)),
          ),
      ),
      allowed: allowed.map(({ key }) => key),
      onGoalMissed: () => view?.fail(GOAL_MISSED),
    });
    const { reply, isOk = false, problems = [], refused = [] } = view ?? {};
    run = {
      ...running,
      ended: Date.now(),
      ok: isOk,
      said: cut(reply || problems.at(-1) || "There was no answer."),
      problems: reply ? problems : problems.slice(0, -1),
      refused,
      conversation,
      ...(isRepeated && view && quietRun(view, last)),
    };
  } catch (error) {
    run = {
      ...failedRun(schedule, started, error),
      ...remembered,
      files: names,
    };
  } finally {
    clearTimeout(timer);
  }
  schedules.saveRun(run);
  if (run.ok) emptyLog(schedules.logFile(name));
  // Who has just started it by hand waits for a sign that it works.
  if (!run.isQuiet || isAskedFor)
    await tell(
      run.ok ? `Raharness: ${name}` : `Raharness: ${name} did not work`,
      run.isQuiet ? "There is nothing new." : run.said,
    );
  if (arrivals && run.ok) await goOn(name, arrivals);
  if (when.kind !== "once" || when.at > started) return;
  schedules.remove(name);
  await systemScheduler()
    ?.finish(name)
    .catch((error: unknown) => console.error(errorMessage(error)));
}

function emptyLog(file: string): void {
  try {
    truncateSync(file);
  } catch {
    // Not every system has one.
  }
}
