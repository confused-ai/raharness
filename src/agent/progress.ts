import { sortedJson } from "../sorted-json";
import type { Toolbox } from "../tools";
import type { ToolResultBlock, ToolUseBlock } from "../types";
import { harnessNote, splitNote } from "./harness-note";

/** How often the same call may run while it gives the same result. */
const MAX_SAME_RUNS = 2;
/** For tools whose result can change by itself, such as that of a web page. */
const MAX_SAME_VOLATILE_RUNS = 3;
/** Groups of up to this many steps are recognized when they repeat ... */
const MAX_LOOP_STEPS = 3;
/** ... this often. */
const LOOP_ROUNDS = 3;
/** The same failure this often, despite changes: the changes miss the cause. */
const SAME_FAILURES = 3;

const MAX_REFUSED_STEPS = 2;
const MAX_INVALID_STEPS = 3;
const STALE_STEPS_NOTE = 8;
const MAX_STALE_STEPS = 12;

const REFUSAL =
  "Not run: this repeats what you did before, with the same result every time, and nothing has changed since. Use the result that you have, or try something different. To wait for something, use one command that waits longer. If you cannot go on, say what is in the way.";
const INVALID =
  /^(Unknown tool: |Tool input |Not run: (the input|the response))/;
/** Such as a call over the limit for one step. */
const NOT_RUN = /^Not run: /;
/** These differ between two runs with the same outcome. */
const TIMES =
  /(?<!\d)\d+(\.\d+)?\s?(ms|s|sec|seconds)\b|\d\d:\d\d(:\d\d(\.\d+)?)?/g;

type Runs = {
  count: number;
  outcome: string;
  /** The state of everything that tools can change, right after the last run. */
  version: number;
};

type Step = { calls: string; outcome: string };

/** Same for the same input, in whatever order a model writes its fields. */
function callKey({ name, input }: ToolUseBlock): string {
  const sorted = sortedJson(
    input,
    // Only tells the user what the command does, in other words every time.
    (field) => name === "run_command" && field === "description",
  );
  return shortKey(`${name} ${sorted}`);
}

/** Inputs and results can be long, and one is kept for every step. */
const shortKey = (text: string): string => Bun.hash(text).toString(36);

const isInvalid = ({ problem }: ToolUseBlock, result: ToolResultBlock) =>
  problem !== undefined ||
  Boolean(result.is_error && INVALID.test(result.content));

/** Why the turn should end. */
export type NoProgress = "no_progress" | "invalid_calls";

/**
 * Notices when a turn goes round in circles, which small models do more often
 * than large ones. Judges only by what was called and what came back: it says
 * so first, then refuses such calls, and then ends the turn.
 */
export class Progress {
  private version = 0;
  private readonly runs = new Map<string, Runs>();
  private readonly failures = new Map<string, Runs>();
  private readonly seen = new Set<string>();
  private steps: Step[] = [];
  private refused = new Set<string>();
  /** What came back so far, if the current step is one round more of a loop. */
  private loopOutcome?: string;
  private refusedSteps = 0;
  private invalidSteps = 0;
  private staleSteps = 0;
  private removed = 0;

  constructor(private readonly tools: Toolbox) {}

  /** The model may repeat calls whose results it does not see any more. */
  forgetRuns(): void {
    this.runs.clear();
  }

  /** Call before each request, with how much of this turn is not in it. */
  showsWithout(removed: number): void {
    if (removed !== this.removed) this.forgetRuns();
    this.removed = removed;
  }

  /** Call before the calls of a step run. Returns why some may not, by their id. */
  refusals(calls: ToolUseBlock[]): Map<string, string> {
    this.loopOutcome = this.outcomeInLoop(calls);
    const isLoop = this.loopOutcome !== undefined;
    let changesFirst = false;
    const repeated = calls.filter((call) => {
      const { count = 0, version } = this.runs.get(callKey(call)) ?? {};
      const isRepeated =
        isLoop ||
        (!changesFirst &&
          version === this.version &&
          count >= this.maxRuns(call));
      // The tests may run again after an edit in the same step.
      if (!isRepeated && !this.isReadOnly(call)) changesFirst = true;
      return isRepeated;
    });
    this.refused = new Set(repeated.map(({ id }) => id));
    return new Map(repeated.map(({ id }) => [id, REFUSAL]));
  }

  /** Call with the results of a step. What the model should notice is added. */
  add(
    calls: ToolUseBlock[],
    results: ToolResultBlock[],
  ): { results: ToolResultBlock[]; stop?: NoProgress } {
    const outcomes = results.map(({ content }) =>
      // Where a result comes from makes no difference.
      shortKey(splitNote(content).output.replace(TIMES, "#")),
    );
    const isValid = calls.map(
      (call, index) => !isInvalid(call, results[index]),
    );
    const hasRun = calls.map(
      ({ id }, index) =>
        isValid[index] &&
        !this.refused.has(id) &&
        !(results[index].is_error && NOT_RUN.test(results[index].content)),
    );

    const notes = new Set<string>();
    let isStale = true;
    const counted = new Set<string>();
    for (const [index, call] of calls.entries()) {
      if (!hasRun[index]) continue;
      const key = callKey(call);
      const outcome = outcomes[index];
      if (!this.seen.has(key + outcome)) isStale = false;
      this.seen.add(key + outcome);
      // The same call twice in one step counts once.
      if (counted.has(key)) continue;
      counted.add(key);

      // Calls that depend on each other ran in this order.
      const versionBefore = this.version;
      if (!this.isReadOnly(call)) this.version++;
      const before = this.runs.get(key);
      const isSame =
        before?.outcome === outcome && before.version === versionBefore;
      const count = isSame ? before.count + 1 : 1;
      this.runs.set(key, { count, outcome, version: this.version });
      if (count >= this.maxRuns(call))
        notes.add(
          `This is the same call of ${call.name} as before, with the same result, and nothing has changed in between. It will not run again like this.`,
        );
      const failures = this.countFailures(
        call,
        results[index],
        outcome,
        isSame,
      );
      if (failures > 0 && failures % SAME_FAILURES === 0)
        notes.add(
          `This command has now failed ${failures} times with the same output, although other things were changed in between. So the changes do not reach the cause. Read the output again, and check your assumption before you change more.`,
        );
    }

    this.steps = [
      ...this.steps,
      {
        calls: this.stepKey(calls),
        outcome: this.loopOutcome ?? outcomes.join(),
      },
    ].slice(-MAX_LOOP_STEPS * LOOP_ROUNDS);
    const count = (before: number, applies: boolean) =>
      applies ? before + 1 : 0;
    this.refusedSteps = count(
      this.refusedSteps,
      calls.every(({ id }) => this.refused.has(id)),
    );
    this.invalidSteps = count(this.invalidSteps, !isValid.includes(true));
    this.staleSteps = count(this.staleSteps, isStale);
    if (this.staleSteps === STALE_STEPS_NOTE)
      notes.add(
        `The last ${STALE_STEPS_NOTE} steps brought nothing new. Stop and think: what do you know, what is missing, and which other way is there? If there is none, say what is in the way.`,
      );
    return { results: withNotes(results, [...notes]), stop: this.verdict() };
  }

  private verdict(): NoProgress | undefined {
    if (this.invalidSteps >= MAX_INVALID_STEPS) return "invalid_calls";
    return this.refusedSteps >= MAX_REFUSED_STEPS ||
      this.staleSteps >= MAX_STALE_STEPS
      ? "no_progress"
      : undefined;
  }

  private isReadOnly({ name }: ToolUseBlock): boolean {
    return this.tools.find(name)?.readOnly ?? true;
  }

  private maxRuns({ name }: ToolUseBlock): number {
    return this.tools.find(name)?.volatile
      ? MAX_SAME_VOLATILE_RUNS
      : MAX_SAME_RUNS;
  }

  /** How often a command failed in a row with the same output after changes. */
  private countFailures(
    call: ToolUseBlock,
    { content, is_error }: ToolResultBlock,
    outcome: string,
    isRepetition: boolean,
  ): number {
    if (call.name !== "run_command" || is_error) return 0;
    const key = callKey(call);
    if (content.startsWith("exit code: 0")) {
      this.failures.delete(key);
      return 0;
    }
    if (isRepetition) return 0;
    const before = this.failures.get(key);
    const count = before?.outcome === outcome ? before.count + 1 : 1;
    this.failures.set(key, { count, outcome, version: this.version });
    return count;
  }

  private stepKey(calls: ToolUseBlock[]): string {
    return calls.map(callKey).sort().join();
  }

  /**
   * If the last steps were a loop and these calls would go on with it, returns
   * what they led to in the last round.
   */
  private outcomeInLoop(calls: ToolUseBlock[]): string | undefined {
    const next = this.stepKey(calls);
    for (let length = 1; length <= MAX_LOOP_STEPS; length++) {
      const last = this.steps.slice(-length * LOOP_ROUNDS);
      if (last.length < length * LOOP_ROUNDS || last[0].calls !== next)
        continue;
      const isLoop = last.every((step, index) => {
        const before = last[index - length] ?? step;
        return step.calls === before.calls && step.outcome === before.outcome;
      });
      if (isLoop) return last[0].outcome;
    }
    return undefined;
  }
}

/** At the end of the last result: the model reads that right before it goes on. */
function withNotes(
  results: ToolResultBlock[],
  notes: string[],
): ToolResultBlock[] {
  if (notes.length === 0) return results;
  return results.map((result, index) =>
    index === results.length - 1
      ? {
          ...result,
          content: `${result.content}\n\n${harnessNote(notes.join(" "))}`,
        }
      : result,
  );
}
