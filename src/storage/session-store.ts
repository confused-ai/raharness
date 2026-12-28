import type { Database } from "bun:sqlite";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { startsTurn } from "../agent/history";
import { historyFolder } from "../paths";
import { isFromSchedule } from "../schedule/run-note";
import type { Conversation, Message, ToolResultBlock } from "../types";
import { totalTokens } from "../usage";
import { ConversationSearch, type Passage } from "./conversation-search";
import { openDatabase } from "./database";
import { gitBranch } from "./git-branch";
import { readOldHistory } from "./old-history";
import { withoutNotes } from "../agent/notes";
import { printable } from "../printable";
import { WorkNotes, type SavedWork } from "./work-notes";
import {
  appendToTranscript,
  parseTranscript,
  type FileEnd,
  type Transcript,
  type TranscriptLine,
  type UndoPoint,
} from "./transcript";

const INDEX_VERSION = 1;
/** Of the conversation that a copy comes from, in its title. */
const MAX_ORIGINAL_CHARS = 30;
const SCHEDULED_TITLE = "[Scheduled] ";
/** Each message brings the notes on work up to date, but nobody should wait for it. */
const MAX_NOTING_MS = 200;
const DAY_MS = 24 * 60 * 60 * 1_000;

export type SessionInfo = {
  id: string;
  title: string;
  branch: string | null;
  updatedAt: number;
  messageCount: number;
};

/** Whether nobody but the clock has written in it. */
export const isScheduled = ({ title }: SessionInfo): boolean =>
  title.startsWith(SCHEDULED_TITLE);

export type SessionMatch = SessionInfo & { passages: Passage[] };

/** What this process knows to be in a transcript file. */
type Saved = FileEnd &
  Pick<Conversation, "summary" | "summarizedCount"> & { messageCount: number };

/** The first message. For a copy, the first one that is new comes before it. */
function titleFrom(conversation: Conversation): string {
  const title = ownTitle(conversation);
  return isScheduledRun(conversation) ? `${SCHEDULED_TITLE}${title}` : title;
}

/** Only what the clock started. Once the user goes on with it, it is theirs. */
const isScheduledRun = ({ messages }: Conversation): boolean =>
  messages.length > 0 &&
  isFromSchedule(messages[0]) &&
  messages.filter(startsTurn).length === 1;

function ownTitle({ messages, copiedCount }: Conversation): string {
  const firstOf = (some: Message[], maxChars?: number) =>
    printable(
      withoutNotes(String(some.find(startsTurn)?.content ?? "")),
      maxChars,
    );
  if (!copiedCount) return firstOf(messages);
  const original = firstOf(messages, MAX_ORIGINAL_CHARS);
  const own = firstOf(messages.slice(copiedCount));
  return own ? `${own} (from: ${original})` : `${original} (copy)`;
}

const headerFor = (
  id: string,
  workspace: string,
  { copiedCount }: Conversation,
  ts: number,
): TranscriptLine => ({
  type: "session",
  ts,
  version: 1,
  id,
  workspace,
  copiedCount,
});

/**
 * Saves each conversation in a JSONL file that only grows, and keeps an index
 * of them in SQLite. The files are what counts: the index is brought up to date
 * with them at every start, and can be deleted.
 */
export class SessionStore {
  /** Something the user should know about, after opening. */
  readonly notice: string | undefined;
  private readonly index: Database;
  private readonly transcripts: string;
  private readonly saved = new Map<string, Saved>();
  /** Made by the first search. */
  private searcher: ConversationSearch | undefined;
  /** Made when they are first needed. */
  private notes: WorkNotes | undefined;

  /** The default is outside the project, where sandboxed commands cannot reach it. */
  constructor(folder?: string) {
    const root = historyFolder(folder);
    this.transcripts = join(root, "sessions");
    mkdirSync(this.transcripts, { recursive: true, mode: 0o700 });
    // ../secrets.ts hides these file names from commands: change them together.
    this.index = openDatabase(join(root, "raharness-index.db"));
    this.notice = this.exclusively(() => {
      const { user_version: version } = this.index
        .query<{ user_version: number }, []>("PRAGMA user_version")
        .get()!;
      if (version > INDEX_VERSION)
        throw new Error("The history was created by a newer version.");
      this.index.exec(`
        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          workspace TEXT NOT NULL,
          branch TEXT,
          title TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          message_count INTEGER NOT NULL,
          token_count INTEGER NOT NULL,
          file_bytes INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS sessions_recent ON sessions (workspace, updated_at);
      `);
      this.updateIndex();
      const oldFile = join(root, "raharness.db");
      let notice: string | undefined;
      if (version === 0 && existsSync(oldFile)) {
        const count = this.importOldHistory(oldFile);
        notice = `Moved ${count} saved conversation${count === 1 ? "" : "s"} to the new history format. The old copy in ${oldFile} is no longer used; delete it when you like.`;
      }
      this.index.exec(`PRAGMA user_version = ${INDEX_VERSION}`);
      return notice;
    });
  }

  /**
   * Appends what is new. Called once for each completed step, never while
   * streaming. Fewer messages than before mean that the user has undone some.
   */
  save(id: string, workspace: string, conversation: Conversation): void {
    this.exclusively(() =>
      this.write(id, workspace, conversation, Date.now(), gitBranch(workspace)),
    );
  }

  /**
   * Records a reply before its tools run, so that a crash cannot hide what they
   * did. The next save makes it a normal part of the conversation.
   */
  stepStarted(id: string, workspace: string, conversation: Conversation): void {
    this.exclusively(() => {
      const ts = Date.now();
      const saved = this.saved.get(id);
      const { messages, usage } = conversation;
      const lines: TranscriptLine[] = [];
      if (!saved) lines.push(headerFor(id, workspace, conversation, ts));
      lines.push({
        type: "step",
        ts,
        messages: messages.slice(saved?.messageCount ?? 0),
        usage,
      });
      this.appendUnfinished(id, lines);
    });
  }

  /** Records the result of a call in the step that was started last. */
  toolFinished(id: string, result: ToolResultBlock): void {
    this.exclusively(() =>
      this.appendUnfinished(id, [{ type: "result", ts: Date.now(), result }]),
    );
  }

  /** Does nothing if the conversation is not saved. */
  addUndoPoint(id: string, point: UndoPoint): void {
    this.exclusively(() => {
      const before = this.saved.get(id)?.fileBytes;
      if (before === undefined) return;
      this.appendUnfinished(id, [{ type: "undo-point", ...point }]);
      // Still up to date if it was, so the next start need not read the file.
      this.index
        .query(
          "UPDATE sessions SET file_bytes = ? WHERE id = ? AND file_bytes = ?",
        )
        .run(this.saved.get(id)!.fileBytes, id, before);
    });
  }

  /** A folder's conversations, newest first. */
  list(workspace: string): SessionInfo[] {
    return this.index
      .query<SessionInfo, [string]>(
        `SELECT id, title, branch, updated_at AS updatedAt, message_count AS messageCount
         FROM sessions WHERE workspace = ? AND message_count > 0
         ORDER BY updated_at DESC, rowid DESC`,
      )
      .all(workspace);
  }

  /**
   * A folder's conversations in which the words were written, the best match
   * first. Of the conversation `current`, only messages before `end` count.
   * Copies of a conversation are left out if they add nothing.
   */
  search(
    workspace: string,
    text: string,
    current: { id: string; end: number },
  ): SessionMatch[] {
    const search = (this.searcher ??= this.exclusively(
      () => new ConversationSearch(this.index),
    ));
    // One by one, so that other processes do not wait for all of them.
    for (const { id, bytes } of search.outdated(workspace))
      this.exclusively(() =>
        search.read(id, bytes, this.readable(id)?.messages ?? []),
      );
    const sessions = new Map(
      this.list(workspace).map((session) => [session.id, session]),
    );
    const seen = new Set<string>();
    return [...search.find(workspace, text, current)].flatMap(
      ([id, passages]) => {
        const session = sessions.get(id);
        const isNew = passages.some(({ text }) => !seen.has(text));
        for (const { text } of passages) seen.add(text);
        return session && isNew ? [{ ...session, passages }] : [];
      },
    );
  }

  /** What can be read of a transcript, without going on with it. */
  private readable(id: string): Conversation | undefined {
    try {
      return parseTranscript(readFileSync(this.pathOf(id)))?.conversation;
    } catch {
      return undefined;
    }
  }

  /**
   * Notes on the work in a folder's conversations, the latest first. `except` is
   * not read. After an update there can be many to read: then the latest are read
   * now, and the others with the next calls.
   */
  workNotes(
    workspace: string,
    { except, maxMs = MAX_NOTING_MS }: { except?: string; maxMs?: number } = {},
  ): SavedWork[] {
    const notes = (this.notes ??= this.exclusively(
      () => new WorkNotes(this.index),
    ));
    const end = performance.now() + maxMs;
    for (const { id, bytes } of notes.outdated(workspace)) {
      if (id === except) continue;
      if (performance.now() > end) break;
      this.exclusively(() => notes.read(id, bytes, this.readable(id)));
    }
    return notes.list(workspace).filter(({ session }) => session !== except);
  }

  load(id: string): Conversation {
    return this.open(id).conversation;
  }

  /** A conversation with all that is needed to go on with it. */
  open(id: string): Pick<Transcript, "conversation" | "undoPoints"> {
    const path = this.pathOf(id);
    if (!existsSync(path))
      throw new Error("That conversation no longer exists.");
    const file = readFileSync(path);
    const transcript = parseTranscript(file);
    if (!transcript)
      throw new Error("That conversation was never fully saved.");
    const { conversation, undoPoints, savedCount, validBytes } = transcript;
    this.remember(id, conversation, validBytes, file.length);
    // What was recovered is written like new messages with the next save.
    this.saved.get(id)!.messageCount = savedCount;
    return { conversation, undoPoints };
  }

  delete(id: string): void {
    this.exclusively(() => this.remove(id));
  }

  /** Applies to every folder's conversations. */
  deleteOlderThan(days: number): void {
    this.exclusively(() => {
      const old = this.index
        .query<{ id: string }, [number]>(
          "SELECT id FROM sessions WHERE updated_at < ?",
        )
        .all(Date.now() - days * DAY_MS);
      for (const { id } of old) this.remove(id);
    });
  }

  close(): void {
    this.index.close();
  }

  /** The index's write lock also keeps other processes away from the transcripts. */
  private exclusively<T>(action: () => T): T {
    return this.index.transaction(action).immediate();
  }

  private pathOf(id: string): string {
    return join(this.transcripts, `raharness-${id}.jsonl`);
  }

  private remember(
    id: string,
    { messages, summary, summarizedCount }: Conversation,
    validBytes: number,
    fileBytes = validBytes,
  ): void {
    this.saved.set(id, {
      messageCount: messages.length,
      summary,
      summarizedCount,
      validBytes,
      fileBytes,
    });
  }

  /** Does not touch the index: after a crash it is brought up to date anyway. */
  private appendUnfinished(id: string, lines: TranscriptLine[]): void {
    const saved = this.saved.get(id);
    const bytes = appendToTranscript(this.pathOf(id), lines, saved);
    this.saved.set(id, {
      messageCount: 0,
      summarizedCount: 0,
      ...saved,
      validBytes: bytes,
      fileBytes: bytes,
    });
  }

  private remove(id: string): void {
    rmSync(this.pathOf(id), { force: true });
    this.index.query("DELETE FROM sessions WHERE id = ?").run(id);
    this.saved.delete(id);
  }

  private write(
    id: string,
    workspace: string,
    conversation: Conversation,
    ts: number,
    branch?: string,
  ): void {
    const { messages, summary, summarizedCount, usage } = conversation;
    const saved = this.saved.get(id);
    const lines: TranscriptLine[] = [];
    if (!saved) lines.push(headerFor(id, workspace, conversation, ts));
    for (const message of messages.slice(saved?.messageCount ?? 0))
      lines.push({ type: "message", ts, ...message });
    if (
      summary !== saved?.summary ||
      summarizedCount !== (saved?.summarizedCount ?? 0)
    )
      lines.push({ type: "summary", ts, text: summary, summarizedCount });
    lines.push({
      type: "checkpoint",
      ts,
      messageCount: messages.length,
      ...(messages.length < (saved?.messageCount ?? 0) && { undone: true }),
      usage,
      branch,
    });

    const bytes = appendToTranscript(this.pathOf(id), lines, saved);
    this.remember(id, conversation, bytes);
    this.addToIndex(
      id,
      {
        conversation,
        workspace,
        branch,
        createdAt: ts,
        updatedAt: ts,
        validBytes: bytes,
      },
      bytes,
    );
  }

  private addToIndex(
    id: string,
    transcript: Omit<Transcript, "savedCount" | "undoPoints">,
    fileBytes: number,
  ): void {
    const { messages, usage } = transcript.conversation;
    this.index
      .query(
        `INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           branch = excluded.branch,
           title = excluded.title,
           updated_at = excluded.updated_at,
           message_count = excluded.message_count,
           token_count = excluded.token_count,
           file_bytes = excluded.file_bytes`,
      )
      .run(
        id,
        transcript.workspace,
        transcript.branch ?? null,
        titleFrom(transcript.conversation),
        transcript.createdAt,
        transcript.updatedAt,
        messages.length,
        totalTokens(usage),
        fileBytes,
      );
  }

  /** Reads only the transcripts that changed without the index, such as after a crash. */
  private updateIndex(): void {
    const indexed = new Map(
      this.index
        .query<{ id: string; bytes: number }, []>(
          "SELECT id, file_bytes AS bytes FROM sessions",
        )
        .all()
        .map(({ id, bytes }) => [id, bytes]),
    );
    for (const name of readdirSync(this.transcripts)) {
      const id = /^raharness-([\w-]+)\.jsonl$/.exec(name)?.[1];
      if (!id) continue;
      const bytes = indexed.get(id);
      indexed.delete(id);
      const path = this.pathOf(id);
      if (statSync(path).size === bytes) continue;
      try {
        const file = readFileSync(path);
        const transcript = parseTranscript(file);
        if (transcript) this.addToIndex(id, transcript, file.length);
      } catch {
        // Damaged. If it was listed it stays listed, and opening it says so.
      }
    }
    for (const id of indexed.keys())
      this.index.query("DELETE FROM sessions WHERE id = ?").run(id);
  }

  /** Returns how many conversations were imported. */
  private importOldHistory(file: string): number {
    let count = 0;
    for (const { id, workspace, updatedAt, load } of readOldHistory(file)) {
      const path = this.pathOf(id);
      if (existsSync(path)) {
        if (parseTranscript(readFileSync(path))) continue;
        rmSync(path);
      }
      this.write(id, workspace, load(), updatedAt);
      count++;
    }
    return count;
  }
}
