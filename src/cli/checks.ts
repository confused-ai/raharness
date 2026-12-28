import {
  KnownResults,
  Verification,
  type CheckRun,
  type NoChecks,
} from "../agent/verify";
import {
  CHECK_KINDS,
  findChecks,
  type Check,
  type CheckKind,
} from "../checks/find";
import { errorMessage } from "../errors";
import { projectChecksFile } from "../paths";
import { printable } from "../printable";
import {
  loadChecks,
  saveChecks,
  type SavedChecks,
} from "../storage/project-checks";
import type { TurnFiles } from "../agent/turn-files";
import { background, isRunning } from "../tools/background";
import { MAX_TOOL_OUTPUT_CHARS } from "../tools/output";
import { runCommand } from "../tools/run-command";
import { outputText, runShell } from "../tools/shell";
import type { ToolUseBlock } from "../types";
import type { View } from "./view";

const LABELS: Record<CheckKind, string> = {
  typecheck: "type check",
  lint: "linter",
  test: "tests",
};
const MAX_DEFINITION_CHARS = 200;
const MAX_NAME_CHARS = 120;
const USAGE =
  "/checks on uses these, /checks off turns checks off here, /checks test <command> sets a command (or typecheck, or lint), /checks test off leaves it out, /checks reset starts over.";

type Ask = (
  title: string,
  choices: string[],
) => Promise<{ choice: number; text: string } | undefined>;

const isSame = (a: Check, b: Check): boolean =>
  a.kind === b.kind && a.command === b.command && a.definition === b.definition;

const areSame = (a: Check[], b: Check[]): boolean =>
  a.length === b.length && a.every((check, index) => isSame(check, b[index]!));

const isIn = (checks: Check[], check: Check): boolean =>
  checks.some((each) => isSame(each, check));

/** The commands that the user has written, not those that were found. */
const ownChecks = ({ found, use }: SavedChecks): Check[] =>
  use.filter((check) => !isIn(found, check));

/** What the user has confirmed and nobody has changed since. */
const stillConfirmed = (saved: SavedChecks, found: Check[]): Check[] =>
  saved.use.filter((check) => !isIn(saved.found, check) || isIn(found, check));

const sorted = (checks: Check[]): Check[] =>
  CHECK_KINDS.flatMap((kind) => checks.filter((check) => check.kind === kind));

const withCheck = (checks: Check[], check: Check): Check[] =>
  sorted([...checks.filter(({ kind }) => kind !== check.kind), check]);

/** What was found, with the commands of the user in their place. */
const proposal = (found: Check[], saved?: SavedChecks): Check[] =>
  (saved ? ownChecks(saved) : []).reduce(withCheck, found);

function describe({ kind, command, definition }: Check): string {
  const meaning = printable(definition).slice(0, MAX_DEFINITION_CHARS);
  return `  ${LABELS[kind].padEnd(10)}  ${printable(command)}${meaning && `  (${meaning})`}`;
}

const listOf = (checks: Check[]): string => checks.map(describe).join("\n");

/**
 * Which checks run in this project. The files of a project only propose them:
 * what runs, the user has confirmed, and a changed command is asked for again.
 */
export class ProjectChecks {
  known = new KnownResults();
  /** What was asked about in this session, whether it was answered or not. */
  private readonly asked = new Set<string>();
  private hasSaidNone = false;

  constructor(
    private readonly workspace: string,
    private readonly file = projectChecksFile(),
  ) {}

  async confirmed(ask: Ask, isAfter: boolean): Promise<Check[] | NoChecks> {
    const saved = this.saved();
    // A change of the files does not make a no a yes.
    if (saved?.use.length === 0) return { reason: "", isWanted: true };
    const found = await findChecks(this.workspace);
    if (saved && areSame(found, saved.found)) return saved.use;

    const checks = proposal(found, saved);
    if (checks.length === 0) return this.none(isAfter);
    const key = JSON.stringify(found);
    if (!this.asked.has(key)) {
      this.asked.add(key);
      const use = await askFor(checks, ask, isAfter && saved !== undefined);
      if (use) {
        this.save({ found, use });
        return use.length > 0 ? use : { reason: "", isWanted: true };
      }
    }
    if (saved && areSame(stillConfirmed(saved, found), saved.use))
      return saved.use;
    return {
      reason: saved
        ? "the checks of this project have changed, and you have not confirmed them. /checks shows them"
        : "you have not confirmed the checks of this project. /checks shows them",
      isWanted: false,
    };
  }

  /** Runs /checks. Returns undefined for other input. */
  async command(input: string): Promise<string | undefined> {
    const [, given] = /^\/checks(?:\s+(.*))?$/is.exec(input) ?? [];
    if (!/^\/checks(?:\s|$)/i.test(input)) return undefined;
    const saved = this.saved();
    const found = await findChecks(this.workspace);
    const checks = proposal(found, saved);
    const action = (given ?? "").trim();
    switch (action.toLowerCase()) {
      case "":
      case "show":
        return this.show(checks, found, saved);
      case "on":
        if (checks.length === 0) return `No checks were found here.\n${USAGE}`;
        return this.use(checks, found);
      case "off":
        return this.use([], found);
      case "reset":
        this.known = new KnownResults();
        this.asked.clear();
        this.hasSaidNone = false;
        this.save(undefined);
        return "Forgotten. You will be asked before the next change.";
    }
    const [, name, command] = /^(\S+)\s+(.+)$/s.exec(action) ?? [];
    const kind = CHECK_KINDS.find((each) => each === name?.toLowerCase());
    if (!kind || !command) return USAGE;
    // Nothing that the user has not seen is turned on along with it.
    const current = saved ? stillConfirmed(saved, found) : [];
    if (command.trim().toLowerCase() === "off")
      return this.use(
        (saved ? current : checks).filter((check) => check.kind !== kind),
        found,
      );
    const own = { kind, command: command.trim(), definition: "" };
    return this.use(withCheck(current, own), found);
  }

  private saved(): SavedChecks | undefined {
    return loadChecks(this.workspace, this.file);
  }

  private save(checks: SavedChecks | undefined): void {
    saveChecks(this.workspace, checks, this.file);
  }

  private none(isAfter: boolean): NoChecks {
    const reason =
      "no checks were found in this project. /checks can set a command";
    // Worth knowing once, but not after every change.
    const isKnown = this.hasSaidNone;
    if (isAfter) this.hasSaidNone = true;
    return { reason, isWanted: isKnown, areMissing: true };
  }

  private use(use: Check[], found: Check[]): string {
    this.save({ found, use });
    return use.length > 0
      ? `These checks run here from now on:\n${listOf(use)}`
      : "No checks run here. /checks on turns them on.";
  }

  private show(checks: Check[], found: Check[], saved?: SavedChecks): string {
    if (saved && saved.use.length === 0)
      return `Checks are turned off here.${checks.length > 0 ? ` Found:\n${listOf(checks)}` : ""}\n${USAGE}`;
    if (checks.length === 0) return `No checks were found here.\n${USAGE}`;
    return saved && areSame(found, saved.found)
      ? `These checks run before the first change and after the last one:\n${listOf(saved.use)}\n${USAGE}`
      : `These checks are not confirmed yet:\n${listOf(checks)}\n${USAGE}`;
  }
}

/** Undefined if there is no answer. */
async function askFor(
  checks: Check[],
  ask: Ask,
  haveChanged: boolean,
): Promise<Check[] | undefined> {
  const title = haveChanged
    ? "The checks of this project have changed, maybe through this work. Use them?"
    : "Check the work in this project with these commands?";
  const others = checks.filter(({ kind }) => kind !== "test");
  const choices: [string, Check[]][] = [["Yes", checks]];
  if (others.length > 0 && others.length < checks.length)
    choices.push(["Yes, but without the tests", others]);
  const answer = await ask(
    `${title}\n${listOf(checks)}\nThey run in the sandbox, without network: before the first change and after the last one. /checks changes this later.`,
    [
      ...choices.map(([label]) => label),
      "No checks here, or write the command to use instead",
    ],
  );
  if (!answer) return undefined;
  const command = answer.text.trim();
  if (answer.choice < choices.length) return choices[answer.choice]![1];
  return command ? [{ kind: "test", command, definition: "" }] : [];
}

export type CheckerOptions = {
  project: ProjectChecks;
  files: TurnFiles;
  view: View;
  /** Has a question wait until no other is open. */
  inTurn: <T>(ask: () => Promise<T>) => Promise<T>;
  timeoutMs: number;
  signal: AbortSignal;
};

/** Checks the work on one message, and shows how it goes. */
export function startVerification({
  project,
  files,
  view,
  inTurn,
  timeoutMs,
  signal,
}: CheckerOptions): Verification {
  const ask: Ask = (title, choices) =>
    inTurn(async () =>
      signal.aborted ? undefined : view.choose(title, choices, signal),
    );
  return new Verification({
    files,
    checks: (isAfter) => project.confirmed(ask, isAfter),
    run: (check) => runCheck(check, view, timeoutMs, signal),
    stillRunning,
    timeoutMs,
    known: project.known,
    signal,
  });
}

function stillRunning(): string | undefined {
  const names = background
    .list()
    .filter(isRunning)
    .map(({ command }) => `\`${printable(command, MAX_NAME_CHARS)}\``);
  if (names.length === 0) return undefined;
  return `${names.join(", ")} ${names.length > 1 ? "go" : "goes"} on in the background`;
}

async function runCheck(
  { kind, command }: Check,
  view: View,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<CheckRun> {
  const call: ToolUseBlock = {
    type: "tool_use",
    id: crypto.randomUUID(),
    name: runCommand.definition.name,
    input: { command, description: `Check the work: ${LABELS[kind]}` },
  };
  const ended = (content: string, is_error?: true): void =>
    view.toolEnded(call, {
      type: "tool_result",
      tool_use_id: call.id,
      content,
      is_error,
    });
  view.toolStarted(call);
  try {
    const result = await runShell(command, {
      timeoutMs,
      signal,
      onOutput: (latest) => view.toolOutput(call, latest),
      // Without it, some test runners wait for changes instead of ending.
      env: { CI: "1" },
    });
    const { how, exitCode, notes, stdout, stderr } = result;
    if (how === "stopped") throw new Error("Command cancelled by user.");
    const timedOut = how === "timed out";
    ended(
      [
        timedOut
          ? `timed out after ${timeoutMs} ms (exit code ${exitCode})`
          : `exit code: ${exitCode}`,
        ...notes,
        await outputText(result, MAX_TOOL_OUTPUT_CHARS),
      ].join("\n"),
    );
    return { exitCode, timedOut, printed: `${stdout.kept}\n${stderr.kept}` };
  } catch (error) {
    ended(errorMessage(error), true);
    throw error;
  }
}
