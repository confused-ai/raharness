import { bothEnds, joinEnds } from "../tools/output";
import type { CheckKind } from "./find";

/** What a failed check complains about. */
export type Failures = {
  /** Each is the same wherever it stands in its file, so that it is known again. */
  list: string[];
  /** As the tool itself counts them, if it says so in a known way. */
  count?: number;
};

/** What is kept of a run: outputs can be long, and there are many runs. */
export type Result = {
  exitCode: number;
  timedOut: boolean;
  /** Why it says nothing about the project, although it ended. */
  problem?: string;
  failures: Failures;
  /** The output without what passed, shortened. */
  excerpt: string;
  /** The same for two runs that only differ in numbers, such as times. */
  fingerprint: string;
};

/** Longer lines are no messages. Also limits what the patterns have to do. */
const MAX_LINE_CHARS = 500;
/** More than is ever shown of it. */
const MAX_EXCERPT_CHARS = 20_000;

/** Of a line such as `(fail) adds two [0.47ms]`. */
const DURATION = /\s+(?:\[[\d.]+ ?m?s\]|\([\d.]+ ?m?s\))$/;
/** Bun, Jest and Vitest name the file before its tests. */
const TEST_FILE =
  /^(?:(?=.*:$)|\s*(?:FAIL|PASS)\s+)(\S+\.[cm]?[jt]sx?)(?::$|\s|$)/;

/** By test runner. The first group is the name of what failed. */
const FAILED_TESTS: RegExp[] = [
  /^\(fail\) (.+)$/, // Bun
  /^# (Unhandled error between tests)$/, // Bun, for a file that does not load
  /^\s*● (?!Console$|.*Warning:?$|Cannot log after)(.+)$/, // Jest
  /^\s*FAIL\s+(\S.*)$/, // Jest, Vitest and Go, for files, tests and packages
  /^\s*--- FAIL: (.+)$/, // Go
  /^(?:FAILED|ERROR) (\S+\.py\b.*?)(?: - .*)?$/, // pytest
  /^(?:FAIL|ERROR): (\w+ \(.+\).*)$/, // unittest
  /^test (.+) \.\.\. FAILED$/, // Cargo
  /^\s*not ok \d+ - (.+)$/, // TAP
  /^\s*✖ (.+ \([\d.]+ms\))$/, // Node
  /^\s+\d+\) (.+?):?$/, // Mocha
];

/** Lines in which tools count failures. */
const COUNTED: RegExp[] = [
  /^\s*\d+ (?:fail|failing|errors?)$/, // Bun, Mocha
  /^\s*(?:Tests|Test Suites|Test Files):?\s+.*\d/, // Jest, Vitest
  /^=*\s*\d+ (?:failed|passed|errors?|skipped|warnings?)\b.* in [\d.]+s/, // pytest
  /^FAILED \((?:failures|errors)=/, // unittest
  /^(?:#|ℹ) fail \d+$/, // Node
  /^test result: /, // Cargo
  /^Found \d+ errors?\b/, // tsc, mypy and Ruff
  /^\s*✖ \d+ problems? \(/, // ESLint
  /^\d+ errors?, \d+ warnings?/, // Pyright
];
const COUNT =
  /\b(\d+) (?:fail(?:ed|ing)?|errors?)\b|\b(?:failures=|errors=|fail )(\d+)/g;

const PATH = String.raw`[^\s:()]+\.\w+`;
/** Such as `a.ts(1,7): error TS1: …`, `a.py:3: error: …`, `vet: a.go:2:3: …`. */
const PROBLEM = new RegExp(
  String.raw`^(?:vet: )?\s*(${PATH})(?::\d+(?::\d+)?|\(\d+,\d+\))(?::| -)?\s+(.+)$`,
);
const HARMLESS = /^(?:warning|note|info|information|hint|help)\b/i;
/** ESLint names the file once, in a line of its own. */
const FILE_LINE = new RegExp(`^(${PATH})$`);
const ESLINT_PROBLEM = /^\s+\d+:\d+\s+error\s+(.+)$/;
/** Ruff and rustc say first what is wrong and then, in the next line, where. */
const PROBLEM_FIRST = /^(error(?:\[\w+\])?: .+|[A-Z]{1,5}\d{3,4} .+)$/;
const PROBLEM_PLACE = new RegExp(String.raw`^\s*--> (${PATH}):\d+`);
/** Cargo ends with these, and names the target in them. */
const CARGO_END =
  /^error: (?:test failed|could not compile|aborting due|\d+ targets? failed)/;

const PASSED =
  /^\s*(?:\(pass\)|✓|✔|√|PASS\b|ok\b|--- PASS|=== (?:RUN|PAUSE|CONT)\b)|^test .+ \.\.\. ok$|\sPASSED(?:\s|$)/;

const NO_TESTS =
  /^(?:=*[ \t]*no tests ran\b|Ran 0 tests\b|(?:#|ℹ) tests 0$|No tests? (?:files? )?found\b|error: 0 test files matching)/im;
const NOT_AVAILABLE =
  /^(?:\S*python[\d.]*: No module named \S+|error: rustup could not choose .*|make: \*\*\* .*Error 12[67])$/m;

/** Reads what a check printed. */
export function readResult(
  kind: CheckKind,
  {
    exitCode,
    timedOut,
    printed,
  }: { exitCode: number; timedOut: boolean; printed: string },
): Result {
  const output = Bun.stripANSI(printed).replaceAll("\r\n", "\n");
  const lines = output
    .split("\n")
    .map((line) => line.slice(0, MAX_LINE_CHARS).trimEnd());
  return {
    exitCode,
    timedOut,
    problem: timedOut ? undefined : problemOf(kind, exitCode, output),
    failures: { list: failuresIn(kind, lines), count: countIn(lines) },
    excerpt: excerptOf(lines),
    fingerprint: Bun.hash(output.replace(/\d+/g, "0")).toString(36),
  };
}

function problemOf(
  kind: CheckKind,
  exitCode: number,
  output: string,
): string | undefined {
  // What shells say about a command that cannot be found or started.
  if (exitCode === 126 || exitCode === 127)
    return "the command cannot be run here";
  if (exitCode !== 0 && NOT_AVAILABLE.test(output))
    return "the command cannot be run here";
  // Many tools take this for a success.
  return kind === "test" && ranNoTests(output) ? "no tests ran" : undefined;
}

function ranNoTests(output: string): boolean {
  if (NO_TESTS.test(output)) return true;
  // Cargo and Go say it for each part of the project.
  const cargo = output.match(/^running \d+ tests?$/gm);
  if (cargo) return cargo.every((line) => line.startsWith("running 0 "));
  const go = output.match(/^(?:ok|FAIL|\?)\s+\S+\s.*$/gm);
  return !!go?.every((line) => /\[no test(?:s to run| files)\]$/.test(line));
}

function failuresIn(kind: CheckKind, lines: string[]): string[] {
  const tests = kind === "test" ? failedTests(lines) : [];
  // Without any, it may be the code that does not compile.
  return tests.length > 0 ? tests : problemsIn(lines);
}

/** Without repeats: some runners list what failed once more at the end. */
function failedTests(lines: string[]): string[] {
  const failed = new Set<string>();
  let file = "";
  for (const line of lines) {
    file = TEST_FILE.exec(line)?.[1] ?? file;
    for (const pattern of FAILED_TESTS) {
      const name = pattern.exec(line)?.[1];
      if (!name) continue;
      const known = name.replace(DURATION, "").replace(/\s+[\d.]+s$/, "");
      failed.add(file && !known.includes(file) ? `${file}: ${known}` : known);
      break;
    }
  }
  return [...failed];
}

/** With repeats: a file can have the same problem twice. */
function problemsIn(lines: string[]): string[] {
  const problems: string[] = [];
  let file = "";
  let withoutPlace: string | undefined;
  const add = (path: string, message: string): void => {
    const known = message.replace(/\bline \d+/g, "line").replace(/\s+/g, " ");
    problems.push(path ? `${path}: ${known}` : known);
  };
  const addWithoutPlace = (): void => {
    if (withoutPlace) add("", withoutPlace);
    withoutPlace = undefined;
  };

  for (const line of lines) {
    const place = PROBLEM_PLACE.exec(line)?.[1];
    if (place) {
      if (withoutPlace) add(place, withoutPlace);
      withoutPlace = undefined;
      continue;
    }
    if (PROBLEM_FIRST.test(line)) {
      addWithoutPlace();
      if (!CARGO_END.test(line)) withoutPlace = line;
      continue;
    }
    file = FILE_LINE.exec(line)?.[1] ?? file;
    const [, path, message] = PROBLEM.exec(line) ?? [];
    const listed = ESLINT_PROBLEM.exec(line)?.[1];
    if (path && message && !HARMLESS.test(message)) add(path, message);
    else if (listed) add(file, listed);
  }
  addWithoutPlace();
  return problems;
}

function countIn(lines: string[]): number | undefined {
  let count: number | undefined;
  for (const line of lines) {
    if (!COUNTED.some((pattern) => pattern.test(line))) continue;
    count ??= 0;
    for (const [, before, after] of line.matchAll(COUNT))
      count += Number(before ?? after);
  }
  return count;
}

function excerptOf(lines: string[]): string {
  const text = lines
    .filter((line) => !PASSED.test(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return shorten(text, MAX_EXCERPT_CHARS);
}

const LEFT_OUT = "The middle is not shown here.";
/** For the brackets and line ends around that sentence. */
const JOINT_CHARS = LEFT_OUT.length + 20;

/** The first and the last lines of a long text. */
export function shorten(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const { first, last } = bothEnds(text, Math.max(0, maxChars - JOINT_CHARS));
  return joinEnds(first, LEFT_OUT, last);
}

/** Shells add the number of the signal to this. */
const SIGNAL_EXIT = 128;

export type Comparison = {
  /** Failures that were not there before. */
  added: string[];
  /** How many more there are by the tool's own count, if `added` is empty. */
  more: number;
};

/**
 * What is worse than before. Undefined if that cannot be told: the tool does
 * not say in a known way what failed, and its output has changed, or a signal
 * has ended it before it could say everything.
 */
export function compareResults(
  before: Result,
  after: Result,
): Comparison | undefined {
  if (before.fingerprint === after.fingerprint) return { added: [], more: 0 };
  const { list, count } = after.failures;
  const added = withoutKnown(list, before.failures.list);
  if (added.length > 0) return { added, more: 0 };
  if (list.length === 0 && count === undefined) return undefined;
  if (after.exitCode > SIGNAL_EXIT && before.exitCode !== after.exitCode)
    return undefined;
  return {
    added,
    more: Math.max(0, (count ?? 0) - (before.failures.count ?? count ?? 0)),
  };
}

/** Of two that are the same, only one can be known from before. */
function withoutKnown(list: string[], known: string[]): string[] {
  const left = new Map<string, number>();
  for (const each of known) left.set(each, (left.get(each) ?? 0) + 1);
  return list.filter((each) => {
    const count = left.get(each) ?? 0;
    left.set(each, count - 1);
    return count <= 0;
  });
}
