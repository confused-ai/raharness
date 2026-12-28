import type { Database } from "bun:sqlite";
import { isCorrection } from "../agent/correction";
import { splitNote } from "../agent/harness-note";
import { startsTurn } from "../agent/history";
import { withoutNotes } from "../agent/notes";
import { goesOn, withoutGoalRules } from "../agent/own-messages";
import { TurnState } from "../agent/turn-state";
import { rank } from "../matching";
import { messageText } from "../message-text";
import { OutsideText } from "../permissions/outside";
import { isFromSchedule } from "../schedule/run-note";
import { hideSecrets } from "../secrets";
import { TASK_WORDS } from "../skills/match";
import type { Conversation, Message } from "../types";

/** Less than this is not worth a note, unless a file changed or something failed. */
const MIN_CALLS = 4;
const MAX_REQUEST_CHARS = 200;
const MAX_ENDING_CHARS = 300;
const MAX_COMMAND_CHARS = 100;
const MAX_ERROR_CHARS = 160;
const MAX_FILES = 8;
const MAX_FAILURES = 3;
/** So many of the latest are compared with a message. */
const MAX_COMPARED = 500;
const MAX_MATCHES = 2;
/** Fewer words in common can be chance. */
const MIN_WORDS = 2;
/** So much of what a message is about, up to `ENOUGH_WORDS`. */
const MIN_SHARE = 0.4;
const ENOUGH_WORDS = 5;
const MIN_SHARE_OF_BEST = 0.6;

export type Failure = {
  command: string;
  error: string;
  /** Whether the same command worked later. */
  isSolved: boolean;
};

/** What the harness itself knows of one piece of work. No model wrote it. */
export type WorkNote = {
  request: string;
  files: string[];
  failures: Failure[];
  /** The next message, if the user was not content. */
  correction?: string;
  /** How the final answer begins. */
  ending?: string;
};

export type SavedWork = {
  session: string;
  /** Of the user's message in the conversation, from 0. */
  position: number;
  updatedAt: number;
  note: WorkNote;
};

/** What the user wrote, without what the harness added. */
const written = (message: Message): string =>
  withoutNotes(messageText(message)).trim();

/** Hides secrets first: half a secret would no longer look like one. */
function short(text: string, maxChars: number): string {
  const line = hideSecrets(text).replace(/\s+/g, " ").trim();
  return line.length > maxChars
    ? `${line.slice(0, maxChars).toWellFormed()}…`
    : line;
}

const SAYS_WHY =
  /error|exception|cannot|can't|could not|not found|no such|denied|refused|missing|undefined|fatal|unknown/i;
/** Lines that any failing run of a tool has, or that are about something else. */
const SAYS_LITTLE =
  /\bexpect(?:ed)?\b|assert|exited with|exit (?:code|status)|\b\d+ (?:errors?|problems?|failed)\b|^\s*(?:✓|✔|√|\(pass\)|pass\b|ok \d)/i;

/** The line of an output that tells one problem from another, if there is one. */
export const tellingLine = (output: string): string | undefined =>
  output
    .split("\n")
    .find(
      (line) =>
        SAYS_WHY.test(line) &&
        !SAYS_LITTLE.test(line) &&
        (line.match(/\p{L}{2,}/gu) ?? []).length >= 3,
    );

/** The same for the same problem, on another line or at another time. */
export function problemKey(error: string): string | undefined {
  return tellingLine(error)?.toLowerCase().replace(/\d+/g, "#").trim();
}

function errorOf(output: string): string {
  const lines = splitNote(output).output.split("\n").slice(1);
  const line =
    tellingLine(lines.join("\n")) ??
    lines.findLast((text) => text.trim() !== "") ??
    "no output";
  return short(line, MAX_ERROR_CHARS);
}

function endingOf(turn: Message[]): string | undefined {
  const last = turn.at(-1);
  if (last?.role !== "assistant") return undefined;
  if (last.content.some(({ type }) => type === "tool_use")) return undefined;
  return short(messageText(last), MAX_ENDING_CHARS) || undefined;
}

/** What is worth knowing later of one turn, or undefined if that is nothing. */
function noteOf(
  turn: Message[],
  next: string | undefined,
  hadOutsideText: boolean,
): WorkNote | undefined {
  const state = new TurnState();
  let calls = 0;
  for (const message of turn) {
    state.add(message);
    if (message.role === "assistant")
      calls += message.content.filter(({ type }) => type === "tool_use").length;
  }
  const { files, failures } = state;
  const request = short(withoutGoalRules(written(turn[0])), MAX_REQUEST_CHARS);
  if (!request) return undefined;
  if (calls < MIN_CALLS && files.length === 0 && failures.length === 0)
    return undefined;
  const correction =
    next !== undefined && isCorrection(next)
      ? short(next, MAX_REQUEST_CHARS)
      : undefined;
  // Someone else may have steered the rest, and a note reaches later work.
  if (hadOutsideText) return { request, files: [], failures: [], correction };
  return {
    request,
    files: files.slice(-MAX_FILES).map((path) => short(path, MAX_ERROR_CHARS)),
    failures: failures
      .slice(-MAX_FAILURES)
      .map(({ command, output, isSolved }) => ({
        command: short(command, MAX_COMMAND_CHARS),
        error: errorOf(output),
        isSolved,
      })),
    correction,
    ending: endingOf(turn),
  };
}

/** Notes on the work in a conversation, except for what it was copied from. */
export function workNotesIn({
  messages,
  copiedCount = 0,
}: Pick<Conversation, "messages" | "copiedCount">): {
  position: number;
  note: WorkNote;
}[] {
  const starts = messages.flatMap((message, position) =>
    startsTurn(message) && !(position > 0 && goesOn(written(message)))
      ? [position]
      : [],
  );
  let hadOutsideText = false;
  return starts.flatMap((position, index) => {
    const end = starts[index + 1];
    const turn = messages.slice(position, end);
    hadOutsideText ||= new OutsideText(turn).isThere;
    if (position < copiedCount || isFromSchedule(turn[0])) return [];
    const next = end === undefined ? undefined : written(messages[end]);
    const note = noteOf(turn, next, hadOutsideText);
    return note ? [{ position, note }] : [];
  });
}

/** The earlier work that a message seems to be about, the best first. */
export function similarWork(message: string, works: SavedWork[]): SavedWork[] {
  const ranked = rank(
    message,
    works.map((work) => {
      const { request, files, failures, ending = "" } = work.note;
      const errors = failures.map(({ error }) => error);
      return {
        name: request,
        description: [...files, ...errors, ending].join("\n"),
        work,
      };
    }),
    TASK_WORDS,
  );
  const best = ranked[0]?.score ?? 0;
  return ranked
    .filter(
      ({ score, words, asked }) =>
        words >= MIN_WORDS &&
        words >= Math.min(ENOUGH_WORDS, asked * MIN_SHARE) &&
        score >= best * MIN_SHARE_OF_BEST,
    )
    .slice(0, MAX_MATCHES)
    .map(({ item }) => item.work);
}

/**
 * Keeps the notes in the index of conversations. They are made from the
 * transcripts, so nothing is lost with the index, and what the user deletes or
 * takes back leaves no note behind.
 */
export class WorkNotes {
  constructor(private readonly index: Database) {
    index.exec(`
      CREATE TABLE IF NOT EXISTS work_notes (
        session TEXT NOT NULL,
        position INTEGER NOT NULL,
        note TEXT NOT NULL,
        PRIMARY KEY (session, position)
      );
      -- How much of each transcript was read.
      CREATE TABLE IF NOT EXISTS noted (
        session TEXT PRIMARY KEY,
        file_bytes INTEGER NOT NULL
      );
      CREATE TRIGGER IF NOT EXISTS session_notes_removed AFTER DELETE ON sessions BEGIN
        DELETE FROM work_notes WHERE session = old.id;
        DELETE FROM noted WHERE session = old.id;
      END;
    `);
  }

  /** The conversations of a folder that have changed since, the latest first. */
  outdated(workspace: string): { id: string; bytes: number }[] {
    return this.index
      .query<{ id: string; bytes: number }, [string]>(
        `SELECT sessions.id, sessions.file_bytes AS bytes
         FROM sessions LEFT JOIN noted ON noted.session = sessions.id
         WHERE workspace = ? AND sessions.file_bytes IS NOT noted.file_bytes
         ORDER BY updated_at DESC`,
      )
      .all(workspace);
  }

  /** Replaces the notes on a conversation. */
  read(id: string, bytes: number, conversation?: Conversation): void {
    this.index.query("DELETE FROM work_notes WHERE session = ?").run(id);
    const add = this.index.query("INSERT INTO work_notes VALUES (?, ?, ?)");
    for (const { position, note } of conversation
      ? workNotesIn(conversation)
      : [])
      add.run(id, position, JSON.stringify(note));
    this.index
      .query("INSERT OR REPLACE INTO noted VALUES (?, ?)")
      .run(id, bytes);
  }

  /** The notes of a folder, the latest first. */
  list(workspace: string): SavedWork[] {
    return this.index
      .query<Omit<SavedWork, "note"> & { note: string }, [string, number]>(
        `SELECT session, position, updated_at AS updatedAt, note
         FROM work_notes JOIN sessions ON sessions.id = session
         WHERE workspace = ? ORDER BY updated_at DESC, position DESC LIMIT ?`,
      )
      .all(workspace, MAX_COMPARED)
      .map((row) => ({ ...row, note: JSON.parse(row.note) as WorkNote }));
  }
}
