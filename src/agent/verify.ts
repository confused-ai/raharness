import type { Check, CheckKind } from "../checks/find";
import {
  compareResults,
  readResult,
  shorten,
  type Result,
} from "../checks/failures";
import { errorMessage } from "../errors";
import { printable } from "../printable";
import type { FileChange, Snapshot } from "../storage/file-history";
import type { ToolEffect } from "../tools/tool";
import type { Message } from "../types";
import { harnessNote, withoutHarnessNotes } from "./harness-note";
import { changedWriting, checkWriting, type Findings } from "./check-writing";
import { seenBy, type Answer } from "./seen";
import type { TurnFiles } from "./turn-files";

/** How often the agent may correct what the checks found, in one turn. */
const MAX_REPAIRS = 3;
const MAX_LISTED = 20;
const MAX_NAME_CHARS = 200;
/** For one kind of finding on the status line. */
const MAX_FINDINGS_CHARS = 400;
const MAX_KNOWN_RESULTS = 12;
/** The part of the history that a report may take. */
const REPORT_SHARE = 1 / 8;
const MAX_REPORT_CHARS = 8_000;

/** Files that no check of a project looks at. A .txt file can be data. */
const PROSE =
  /\.(?:md|markdown|rst|adoc|docx|pdf|pptx|xlsx)$|(?:^|\/)(?:LICENSE|COPYING|NOTICE|AUTHORS)$/i;
const TESTS =
  /(?:^|\/)(?:tests?|specs?|__tests__|__snapshots__)\/|[._-](?:test|spec)s?\.\w+$|(?:^|\/)test_[^/]*\.py$|\.snap$/;
const SETTINGS =
  /(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|\.?eslint[^/]*|\.oxlintrc\.json|biome\.jsonc?|(?:vitest|jest|vite|babel)\.config\.\w+|\.mocharc[^/]*|bunfig\.toml|pyproject\.toml|setup\.cfg|tox\.ini|pytest\.ini|conftest\.py|\.?mypy\.ini|\.?ruff\.toml|pyrightconfig\.json|(?:GNU)?[Mm]akefile|Cargo\.toml|go\.mod)$/;

const CHECK_NAMES: Record<CheckKind, string> = {
  typecheck: "the type check",
  lint: "the linter",
  test: "the tests",
};

export type CheckRun = { exitCode: number; timedOut: boolean; printed: string };

/** Why there is nothing to run. */
export type NoChecks = {
  reason: string;
  /** The user wants it this way, so there is nothing to tell them. */
  isWanted: boolean;
  /** The project has none, as opposed to some that may not run. */
  areMissing?: boolean;
};

/**
 * What is known about the project after the work:
 * - verified: all checks ran after the last change, and all passed
 * - no_new_failures: what fails failed in the same way before the work
 * - failed: something fails that did not before, or that is not known to have
 * - not_checked: whatever the agent says, nobody knows
 */
export type VerdictStatus =
  "verified" | "no_new_failures" | "failed" | "not_checked";

export type Verdict = {
  status: VerdictStatus;
  /** For the user. */
  summary: string;
  failure?: {
    /** The files that failed. */
    tree: string;
    /** In the words of the harness, so that a model can rely on it. */
    what: string;
    /** In the words of the project: nothing in it is from the harness. */
    output: string;
    /** It is about what the agent wrote, and not about the project's checks. */
    isWriting?: boolean;
  };
};

/**
 * What the checks said about files that have not changed since. Kept for the
 * session: the end of one message is the start of the next.
 */
export class KnownResults {
  private readonly results = new Map<string, Result>();
  /** Checks that did not end in time. They would take as long again. */
  private readonly tooSlow = new Set<string>();
  /** Why no work here can be checked, as far as the user has heard. */
  private readonly told = new Set<string>();

  get(files: string, check: Check): Result | undefined {
    return this.results.get(`${files}\n${idOf(check)}`);
  }

  add(files: string, check: Check, result: Result): void {
    this.results.set(`${files}\n${idOf(check)}`, result);
    const [oldest] = this.results.keys();
    if (this.results.size > MAX_KNOWN_RESULTS) this.results.delete(oldest!);
  }

  /** Whether the user has not heard this yet. True only once. */
  isNews(problem: string): boolean {
    const isNew = !this.told.has(problem);
    this.told.add(problem);
    return isNew;
  }

  isTooSlow(check: Check, timeoutMs: number): boolean {
    return this.tooSlow.has(`${timeoutMs}\n${idOf(check)}`);
  }

  addTooSlow(check: Check, timeoutMs: number): void {
    this.tooSlow.add(`${timeoutMs}\n${idOf(check)}`);
  }
}

export type VerificationOptions = {
  files: TurnFiles;
  /**
   * What the user has confirmed; asks them if that is needed. `isAfter` is true
   * once the work is done, when it may have changed the checks themselves.
   */
  checks: (isAfter: boolean) => Promise<Check[] | NoChecks>;
  /** Throws if it is stopped. */
  run: (check: Check) => Promise<CheckRun>;
  /** What may still change the files after the checks, if anything does. */
  stillRunning?: () => string | undefined;
  timeoutMs: number;
  known: KnownResults;
  signal?: AbortSignal;
};

type Outcome = {
  check: Check;
  state: "passed" | "as_before" | "worse" | "unclear";
  result?: Result;
  /** What fails now and did not before. */
  added: string[];
  /** Whether the check also ran before the work. */
  isCompared: boolean;
  /** Why it is unclear. */
  reason?: string;
};

/**
 * Runs the checks of the project before the first change and after the last
 * one. What an agent says about its own work is not proof, and small models say
 * it most readily. Shared by all agents that work on the message.
 */
export class Verification {
  /** By check, from before the first change. */
  private before: Promise<Map<string, Result>> | undefined;
  private hasWritten = false;
  /** There is no code to check here, so that what was written is what counts. */
  private areMissing = false;
  /** Holds until something acts again: the same files, with the same result. */
  private latest: { tree: string; verdict: Verdict } | undefined;
  /** Totals that the agent was asked about. It may know why they are right. */
  private readonly askedAbout = new Set<string>();

  constructor(private readonly options: VerificationOptions) {}

  /** To be called before a tool runs, instead of the one of `TurnFiles`. */
  async beforeTool(effect: ToolEffect): Promise<void> {
    await this.options.files.beforeTool(effect);
    if (effect.kind === "read-file" || effect.kind === "read-workspace") return;
    // An installation, for example, helps without changing the project's files.
    this.latest = undefined;
    if (effect.kind !== "write-file") return;
    this.hasWritten = true;
    if (PROSE.test(effect.path)) return;
    this.before ??= this.runBefore().catch(() => new Map());
    await this.before;
  }

  /**
   * To be called when the work is done, with what the agent says and what it
   * could know that from. Never fails. Undefined if there is nothing to say:
   * nothing has changed or was cited, or the user wants no checks.
   */
  async verify(answer?: Answer): Promise<Verdict | undefined> {
    try {
      const project = await this.check();
      const writing =
        answer &&
        // Whatever goes wrong here must not hide what the project's checks say.
        (await this.checkAnswer(answer, project).catch(() => undefined));
      return writing && this.areMissing ? writing : together(project, writing);
    } catch (error) {
      return this.options.signal?.aborted
        ? notChecked("it was stopped")
        : notChecked(errorMessage(error));
    }
  }

  /** Texts, tables and sources, which no check of a project looks at. */
  private async checkAnswer(
    answer: Answer,
    project: Verdict | undefined,
  ): Promise<Verdict | undefined> {
    const { files } = this.options;
    const start = await files.before();
    const now = await files.now();
    const isKnown = start !== undefined && now !== undefined;
    const seen = seenBy(answer);
    const changes = isKnown ? await files.changes(start, now) : seen.written;
    const writing = await changedWriting(changes, seen, (path) =>
      files.textBefore(path),
    );
    const isOnlyProse = changes.every(({ path }) => PROSE.test(path));
    const findings = await checkWriting(writing, answer.reply, seen, {
      withNumbers: isOnlyProse,
    });
    // Code is moved and deleted all the time, and has checks of its own.
    if (isKnown && (!project || project.status === "not_checked")) {
      const { moved, lost } = await files.gone(start, now);
      if (moved > 0 && lost.length > 0)
        findings.doubts.push(
          `${lost.length === 1 ? "a file is" : `${lost.length} files are`} gone and not only moved: ${listed(lost)}`,
        );
      else if (moved > 0)
        findings.passed.push(
          `${moved === 1 ? "the moved file is" : `all ${moved} moved files are`} complete`,
        );
    }
    return this.verdictOnWriting(findings, now ? keyOf(now) : "");
  }

  private verdictOnWriting(
    { passed, problems, doubts }: Findings,
    tree: string,
  ): Verdict | undefined {
    const isTotal = (problem: string) => problem.includes(" has totals ");
    const settled = problems.filter((each) => this.askedAbout.has(each));
    const open = problems.filter((each) => !this.askedAbout.has(each));
    for (const each of open.filter(isTotal)) this.askedAbout.add(each);
    const unsure = [...doubts, ...settled];
    const parts = [
      ...(unsure.length > 0
        ? [`Look at this: ${sentence(unsure.join("; "))}`]
        : []),
      ...(passed.length > 0 ? [`Passed: ${sentence(passed.join("; "))}`] : []),
    ].map((part) => printable(part, MAX_FINDINGS_CHARS));
    if (open.length > 0)
      return {
        status: "failed",
        summary: [
          `Checks failed: ${printable(sentence(open.join("; ")), MAX_FINDINGS_CHARS)}`,
          ...parts,
        ].join(" "),
        failure: {
          tree: `${tree} ${Bun.hash(open.join("\n"))}`,
          what: "something in what you wrote is wrong",
          output: open.map((problem) => `- ${problem}`).join("\n"),
          isWriting: true,
        },
      };
    if (parts.length === 0) return undefined;
    return unsure.length > 0
      ? { status: "not_checked", summary: parts.join(" ") }
      : { status: "verified", summary: ["Verified.", ...parts].join(" ") };
  }

  private async check(isSecondTry = false): Promise<Verdict | undefined> {
    const { files, checks, known, signal } = this.options;
    const start = await files.before();
    const now = await files.now();
    if (!start || !now) {
      const { problem } = files;
      return this.hasWritten && problem !== undefined && known.isNews(problem)
        ? notChecked(problem)
        : undefined;
    }
    const changes = await files.changes(start, now);
    if (changes.every(({ path }) => PROSE.test(path))) return undefined;
    const tree = keyOf(now);
    if (this.latest?.tree === tree) return this.latest.verdict;

    const confirmed = await checks(true);
    if (signal?.aborted) return notChecked("it was stopped");
    this.areMissing = !Array.isArray(confirmed) && !!confirmed.areMissing;
    if (!Array.isArray(confirmed))
      return confirmed.isWanted ? undefined : notChecked(confirmed.reason);

    const results = await this.before;
    // If a command changed the files, the message before may know the answer.
    const before = (check: Check): Result | undefined =>
      results?.get(idOf(check)) ?? known.get(keyOf(start), check);
    const outcomes: Outcome[] = [];
    for (const group of inOrder(confirmed)) {
      outcomes.push(
        ...(await Promise.all(
          group.map((check) => this.outcome(check, before(check))),
        )),
      );
      // Tests take long, and say little about code that does not compile.
      if (outcomes.some(({ state }) => state === "worse")) break;
    }

    const after = await files.now();
    const moved = after && (await files.changes(now, after));
    if (moved?.length !== 0) {
      // A check may write files the first time, or the user has.
      if (moved && !isSecondTry) return this.check(true);
      const paths = moved ? listed(moved.map(({ path }) => path)) : "unknown";
      return notChecked(`files changed while the checks ran (${paths})`);
    }
    for (const { check, result } of outcomes)
      if (result && !result.timedOut) known.add(tree, check, result);
    const verdict = verdictOn(outcomes, tree, changes);
    if (verdict.status === "failed") this.latest = { tree, verdict };
    const running = this.options.stillRunning?.();
    return running && verdict.status !== "not_checked"
      ? {
          ...verdict,
          summary: `${verdict.summary} That is how the files are now: ${running}, and may change them.`,
        }
      : verdict;
  }

  private async outcome(
    check: Check,
    before: Result | undefined,
  ): Promise<Outcome> {
    const { known, timeoutMs } = this.options;
    const result = await this.run(check);
    const outcome = { check, result, added: [], isCompared: !!before };
    if (!result || result.timedOut) {
      const seconds = Math.round(timeoutMs / 1_000);
      const problem = `did not end within ${seconds} seconds`;
      // It did before the work, so the work may have made an endless loop.
      if (result && before)
        return { ...outcome, state: "worse", added: [problem] };
      if (result) known.addTooSlow(check, timeoutMs);
      const reason = `${CHECK_NAMES[check.kind]} ${problem}`;
      return { ...outcome, state: "unclear", reason };
    }
    if (result.problem !== undefined) {
      const reason = `${CHECK_NAMES[check.kind]}: ${result.problem}`;
      return { ...outcome, state: "unclear", reason };
    }
    if (result.exitCode === 0) return { ...outcome, state: "passed" };
    const { list } = result.failures;
    if (!before || before.problem !== undefined)
      return { ...outcome, state: "worse", added: list, isCompared: false };
    if (before.exitCode === 0)
      return { ...outcome, state: "worse", added: list };

    const comparison = compareResults(before, result);
    if (!comparison) {
      const reason = `${CHECK_NAMES[check.kind]} failed before the work as well, and it cannot be told whether anything new fails`;
      return { ...outcome, state: "unclear", reason };
    }
    const { added, more } = comparison;
    const isWorse = added.length > 0 || more > 0;
    return { ...outcome, state: isWorse ? "worse" : "as_before", added };
  }

  /** Undefined if it is known to take too long. */
  private async run(check: Check): Promise<Result | undefined> {
    const { known, timeoutMs, run } = this.options;
    if (known.isTooSlow(check, timeoutMs)) return undefined;
    return readResult(check.kind, await run(check));
  }

  /** What failed before the work is not the agent's to answer for. */
  private async runBefore(): Promise<Map<string, Result>> {
    const { files, checks, known, signal } = this.options;
    const results = new Map<string, Result>();
    const start = await files.before();
    // Then nothing can be compared, so there is nothing to ask the user for.
    if (!start) return results;
    const confirmed = await checks(false);
    if (!Array.isArray(confirmed) || signal?.aborted) return results;
    const now = await files.now();
    // A command of the agent may have changed something already.
    if (!now || !(await this.isStillAsBefore(start, now))) return results;

    const tree = keyOf(now);
    for (const group of inOrder(confirmed))
      await Promise.all(
        group.map(async (check) => {
          const result = known.get(tree, check) ?? (await this.run(check));
          if (result?.timedOut) known.addTooSlow(check, this.options.timeoutMs);
          else if (result) results.set(idOf(check), result);
        }),
      );
    const after = await files.now();
    if (!after || !(await this.isStillAsBefore(now, after))) return new Map();
    for (const check of confirmed) {
      const result = results.get(idOf(check));
      if (result) known.add(tree, check, result);
    }
    return results;
  }

  private async isStillAsBefore(from: Snapshot, to: Snapshot) {
    const changes = await this.options.files.changes(from, to);
    return changes.every(({ path }) => PROSE.test(path));
  }
}

const idOf = ({ kind, command, definition }: Check): string =>
  JSON.stringify([kind, command, definition]);

const keyOf = ({ tree, skipped }: Snapshot): string =>
  `${tree} ${Bun.hash(JSON.stringify(Object.entries(skipped).sort()))}`;

/** The quick ones at the same time, and then the tests. */
const inOrder = (checks: Check[]): Check[][] => [
  checks.filter(({ kind }) => kind !== "test"),
  checks.filter(({ kind }) => kind === "test"),
];

/**
 * One verdict on the project and on what was written. The worse one counts, but
 * a doubt about a text does not take back that the tests have passed.
 */
function together(
  project: Verdict | undefined,
  writing: Verdict | undefined,
): Verdict | undefined {
  if (!project || !writing) return project ?? writing;
  const verdict = {
    status: writing.status === "failed" ? writing.status : project.status,
    summary: `${project.summary} ${writing.summary.replace(/^Verified\. /, "")}`,
  };
  const only = project.failure ?? writing.failure;
  if (!project.failure || !writing.failure)
    return only ? { ...verdict, failure: only } : verdict;
  return {
    ...verdict,
    failure: {
      tree: `${project.failure.tree} ${writing.failure.tree}`,
      what: `${project.failure.what}, and ${writing.failure.what}`,
      output: `${project.failure.output}\n\n${writing.failure.output}`,
    },
  };
}

const notChecked = (reason: string): Verdict => ({
  status: "not_checked",
  summary: `Not checked: ${sentence(reason)}`,
});

/** With one full stop at the end, whoever wrote it. */
const sentence = (text: string): string =>
  /[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`;

const joined = (parts: string[]): string =>
  parts.length > 1
    ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`
    : (parts[0] ?? "");

function listed(names: string[], max = 3): string {
  const shown = names
    .slice(0, max)
    .map((name) => printable(name).slice(0, MAX_NAME_CHARS));
  const rest = names.length - shown.length;
  return [...shown, ...(rest > 0 ? [`${rest} more`] : [])].join(", ");
}

const namesOf = (outcomes: Outcome[]): string =>
  joined(outcomes.map(({ check }) => CHECK_NAMES[check.kind]));

function verdictOn(
  outcomes: Outcome[],
  tree: string,
  changes: FileChange[],
): Verdict {
  const inState = (state: Outcome["state"]) =>
    outcomes.filter((outcome) => outcome.state === state);
  const [worse, unclear, asBefore, passed] = [
    inState("worse"),
    inState("unclear"),
    inState("as_before"),
    inState("passed"),
  ];
  const verdict = (status: VerdictStatus, parts: string[]): Verdict => ({
    status,
    summary: [...parts, ...changedChecks(changes)].join(" "),
  });
  const passes = passed.length > 0 ? [`Passed: ${namesOf(passed)}.`] : [];
  const failsAsBefore =
    asBefore.length > 0
      ? [`Failed in the same way before this work: ${namesOf(asBefore)}.`]
      : [];

  if (worse.length > 0) {
    const names = listed(worse.flatMap(({ added }) => added));
    const parts = [
      `Checks failed: ${namesOf(worse)}${names && ` (${names})`}.`,
      ...(worse.every(({ isCompared }) => isCompared)
        ? []
        : ["It is not known whether that was so before this work."]),
    ];
    return { ...verdict("failed", parts), failure: failureOf(worse, tree) };
  }
  if (unclear.length > 0) {
    const reasons = joined(unclear.map(({ reason }) => reason!));
    return verdict("not_checked", [
      `Not checked: ${sentence(reasons)}`,
      ...failsAsBefore,
      ...passes,
    ]);
  }
  if (asBefore.length > 0)
    return verdict("no_new_failures", [
      "Checked: nothing new fails.",
      ...failsAsBefore,
      ...passes,
    ]);
  return passed.length > 0
    ? verdict("verified", ["Verified.", ...passes])
    : notChecked("there are no checks");
}

/** Who writes the tests also decides what they find, so the user should know. */
function changedChecks(changes: FileChange[]): string[] {
  const paths = (isThat: (change: FileChange) => boolean) =>
    changes.filter(isThat).map(({ path }) => path);
  const tests = paths(({ path, kind }) => kind !== "added" && TESTS.test(path));
  const settings = paths(({ path }) => SETTINGS.test(path));
  return [
    ...(tests.length > 0
      ? [`This work changed existing tests: ${listed(tests)}.`]
      : []),
    ...(settings.length > 0
      ? [`It changed files that set up the checks: ${listed(settings)}.`]
      : []),
  ];
}

function failureOf(worse: Outcome[], tree: string): Verdict["failure"] {
  const what = worse.map(({ check, added, isCompared }) => {
    const name = CHECK_NAMES[check.kind];
    if (!isCompared)
      return `${name} failed, and it is not known whether that was so before your changes`;
    const count = added.length > 0 ? `${added.length} ` : "";
    return `${name} failed, with ${count}new ${added.length === 1 ? "failure" : "failures"} that your changes caused`;
  });
  const output = worse.map(({ check, added, result }) =>
    [
      `$ ${check.command}`,
      ...(added.length > 0
        ? [
            "What fails now:",
            ...added
              .slice(0, MAX_LISTED)
              .map((name) => `- ${name.slice(0, MAX_NAME_CHARS)}`),
            ...(added.length > MAX_LISTED
              ? [`- and ${added.length - MAX_LISTED} more`]
              : []),
            "",
          ]
        : []),
      result?.excerpt || "(no output)",
    ].join("\n"),
  );
  return { tree, what: joined(what), output: output.join("\n\n") };
}

/** Decides whether an agent gets another try. One for each turn. */
export class Repairs {
  private count = 0;
  private failedAt: string | undefined;

  /**
   * What to tell the agent so that it goes on, or undefined if the turn ends:
   * nothing failed, it had its tries, or it has not changed anything since.
   */
  next(
    failure: Verdict["failure"],
    maxHistoryChars: number,
  ): Message | undefined {
    if (!failure || this.count >= MAX_REPAIRS) return undefined;
    if (failure.tree === this.failedAt) return undefined;
    this.failedAt = failure.tree;
    this.count++;
    const maxChars = Math.min(
      MAX_REPORT_CHARS,
      Math.floor(maxHistoryChars * REPORT_SHARE),
    );
    const note = failure.isWriting
      ? "The harness compared what you wrote with your sources, your files and your sums: above is what is wrong. Correct it with what you have really read, in the files and in your answer. Do not make up a replacement: leave out what you cannot support. If something is right as it is, change nothing and say why. Then give your whole answer again."
      : `The harness ran the project's checks after your last change: ${failure.what}. Above is what they printed. Find the cause and correct it. Do not remove, skip or weaken tests, and do not change how the checks are set up, only to make them pass. The checks run again when you are done. If you cannot solve it, or if it has nothing to do with your changes, change nothing more and say plainly what still fails.`;
    // Not as a plain text, which would count as a message from the user.
    const text = `${withoutHarnessNotes(shorten(failure.output, maxChars))}\n\n${harnessNote(note)}`;
    return { role: "user", content: [{ type: "text", text }] };
  }
}

/** Tells the agent with the next message what the user has seen as well. */
export const failureNote = (failure: Verdict["failure"]): string | undefined =>
  failure &&
  harnessNote(
    `After your previous answer the harness checked the work once more: ${failure.what}. The user has seen that.`,
  );
