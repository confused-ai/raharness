import { errorMessage } from "../errors";
import { messageText } from "../message-text";
import { withoutNotes } from "../agent/notes";
import { printable } from "../printable";
import {
  KEEP_VERSIONS_MS,
  type FileChange,
  type FileHistory,
  type Snapshot,
} from "../storage/file-history";
import type { UndoPoint } from "../storage/transcript";
import type { Session } from "./session";
import type { View } from "./view";

const MAX_LISTED = 12;
const KEEP = "No, keep everything";
const NOT_COVERED =
  "Not covered: ignored folders such as node_modules, and what commands did outside of this folder's files.";

export const isUndo = (input: string): boolean => /^\/undo$/i.test(input);

/** Returns the number of the choice, or undefined without an answer. */
type Ask = (title: string, choices: string[]) => Promise<number | undefined>;

/** What undoing would do to the files. */
type FilePlan = {
  history: FileHistory;
  before: Snapshot;
  /** From the files of now to those of before. */
  changes: FileChange[];
  /** Those that were changed again after the answer, so by someone else. */
  changedAgain: Set<string>;
  /** Changed by the answer, but without a version to bring back. */
  notKept: string[];
  /** Whether it is not known which changes are from the answer. */
  isGuess: boolean;
};

function listed(lines: string[]): string {
  const hidden = lines.length - MAX_LISTED;
  const shown = lines.slice(0, MAX_LISTED).map((line) => `  ${line}`);
  if (hidden > 0) shown.push(`  … and ${hidden} more`);
  return shown.join("\n");
}

const VERBS = {
  added: "bring back",
  changed: "restore",
  deleted: "delete",
} as const;

const describe = ({ path, kind }: FileChange): string =>
  `${VERBS[kind]} ${printable(path)}`;

async function planFiles(
  { after }: UndoPoint,
  before: Snapshot,
  openHistory: () => Promise<FileHistory>,
): Promise<FilePlan> {
  const history = await openHistory();
  // There is no later version if the harness was stopped during the answer. All
  // that is different now counts then.
  const answered = after && (await history.changes(before.tree, after.tree));
  const now = await history.snapshot(answered?.map(({ path }) => path));
  const later = after ? await history.changes(after.tree, now.tree) : [];
  const byAnswer = answered && new Set(answered.map(({ path }) => path));
  const back = await history.changes(now.tree, before.tree);
  const changes = back.filter(({ path }) => byAnswer?.has(path) ?? true);
  const { skipped } = after ?? now;
  const notKept = Object.keys({ ...before.skipped, ...skipped }).filter(
    (path) => before.skipped[path] !== skipped[path],
  );
  const changedAgain = new Set(later.map(({ path }) => path));
  return { history, before, changes, changedAgain, notKept, isGuess: !after };
}

/** Which of the changes to make, or undefined if the user decides against it. */
async function confirm(
  { changes, changedAgain, isGuess }: FilePlan,
  ask: Ask,
): Promise<FileChange[] | undefined> {
  if (changes.length === 0) return changes;
  const again = changes.filter(({ path }) => changedAgain.has(path));
  const others = changes.filter(({ path }) => !changedAgain.has(path));
  const files = listed([
    ...again.map((change) => `${describe(change)} (changed again since)`),
    ...others.map(describe),
  ]);
  const note = isGuess
    ? " It is not known which changes are from the answer, so this is everything that has changed since then."
    : "";
  const title = `Take back your last message and what it changed?${note}\n${files}`;
  if (again.length === 0)
    return (await ask(title, ["Yes", KEEP])) === 0 ? changes : undefined;
  const choice = await ask(title, [
    "Yes, but leave the files that were changed again",
    "Yes, all of them: the later changes are lost",
    KEEP,
  ]);
  return [others, changes][choice ?? 2];
}

/** Returns the files that are not as they were before. */
async function restore(
  { history, before }: FilePlan,
  chosen: FileChange[],
): Promise<string[]> {
  if (chosen.length === 0) return [];
  const failed = new Set(await history.restore(before.tree, chosen));
  const paths = new Set(chosen.map(({ path }) => path));
  // Only what is on the disk counts.
  const now = await history.snapshot(paths);
  for (const { path } of await history.changes(now.tree, before.tree))
    if (paths.has(path)) failed.add(path);
  return [...failed];
}

function reportOn(
  { notKept }: FilePlan,
  chosen: FileChange[],
  failed: string[],
): string[] {
  const restored = chosen.filter(({ path }) => !failed.includes(path));
  const result = ({ path, kind }: FileChange) =>
    `${printable(path)}: ${kind === "deleted" ? "deleted" : "as before"}`;
  return [
    ...(restored.length > 0 ? [listed(restored.map(result))] : []),
    ...(failed.length > 0
      ? [
          `Could not be restored:\n${listed(failed.map((path) => printable(path)))}`,
        ]
      : []),
    ...(notKept.length > 0
      ? [
          `Changed, but not restored, as no versions of secret and very large files are kept:\n${listed(notKept.map((path) => printable(path)))}`,
        ]
      : []),
    NOT_COVERED,
  ];
}

/** Why the files of a point cannot be brought back, if they cannot. */
function fileProblem({ ts, before, problem }: UndoPoint): string | undefined {
  const isOld = Date.now() - ts > KEEP_VERSIONS_MS;
  return before && isOld
    ? "Their versions from then are no longer kept."
    : before
      ? undefined
      : problem;
}

/**
 * Takes back the user's last message, with the answer and all it changed.
 * Returns what the user wants to have done instead, if they say so.
 */
export async function undoLastMessage(
  session: Session,
  openHistory: () => Promise<FileHistory>,
  view: View,
  signal: AbortSignal,
): Promise<string | undefined> {
  const point = session.lastUndoPoint;
  if (!point) {
    view.note("There is no message to take back in this conversation.");
    return undefined;
  }
  let instead: string | undefined;
  const ask: Ask = async (title, choices) => {
    const answer = await view.choose(title, choices, signal);
    instead = answer?.text || undefined;
    return signal.aborted ? undefined : answer?.choice;
  };
  const kept = (): string | undefined => {
    if (!instead) view.note("Nothing was taken back.");
    return instead;
  };

  let report: string[] = [];
  const problem = fileProblem(point);
  if (problem !== undefined) {
    const title = `The files cannot be brought back: ${problem}\nTake back only the conversation?`;
    if ((await ask(title, ["Yes", KEEP])) !== 0) return kept();
    report = ["The files stay as they are."];
  } else if (point.before)
    try {
      const plan = await planFiles(point, point.before, openHistory);
      const chosen = await confirm(plan, ask);
      if (!chosen) return kept();
      report = reportOn(plan, chosen, await restore(plan, chosen));
    } catch (error) {
      view.problem(
        `The files could not be restored, so the conversation stays as well: ${errorMessage(error)}`,
      );
      return undefined;
    }

  const message = session.conversation.messages[point.messageCount];
  const text = message && withoutNotes(messageText(message)).trim();
  session.goBackTo(point);
  const { messages } = session.conversation;
  if (messages.length > 0) view.conversationOpened(messages);
  const title = printable(text ?? "").slice(0, 80) || "the last message";
  view.note([`Taken back: ${title}`, ...report].join("\n"));
  return undefined;
}
