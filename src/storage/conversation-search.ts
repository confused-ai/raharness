import type { Database } from "bun:sqlite";
import { withoutNotes } from "../agent/notes";
import { messageText } from "../message-text";
import type { Message } from "../types";

/** Enough to fill a list, however many passages one conversation has. */
const MAX_ROWS = 200;
const PASSAGES_EACH = 3;
/** Words around a match. SQLite allows up to 64. */
const PASSAGE_WORDS = 40;
/** Shorter ones would match the beginning of too many others. */
const MIN_PREFIX_CHARS = 4;

export type Passage = {
  /** The position of the message in its conversation, from 0. */
  position: number;
  role: Message["role"];
  text: string;
};

/** What the user and the assistant wrote, without notes, tool calls and results. */
export const writtenIn = (message: Message): string =>
  message.role === "user"
    ? withoutNotes(messageText(message)).trim()
    : messageText(message).trim();

/** Every word is quoted, so that nothing in it is part of the query language. */
function queriesFor(text: string): string[] {
  const words = text
    .replaceAll('"', " ")
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word))
    .map((word) => `"${word}"${word.length >= MIN_PREFIX_CHARS ? "*" : ""}`);
  if (words.length === 0) return [];
  // All words in one message, or else as many as there are.
  return [...new Set([words.join(" AND "), words.join(" OR ")])];
}

/**
 * Finds words in saved conversations, with SQLite's FTS5 and no model. It is
 * brought up to date by a search and not by each save, so that it costs nothing
 * until it is used.
 */
export class ConversationSearch {
  constructor(private readonly index: Database) {
    index.exec(`
      CREATE TABLE IF NOT EXISTS message_text (
        id INTEGER PRIMARY KEY,
        session TEXT NOT NULL,
        position INTEGER NOT NULL,
        role TEXT NOT NULL,
        text TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS message_text_session ON message_text (session);
      CREATE VIRTUAL TABLE IF NOT EXISTS message_words USING fts5 (
        text, content = 'message_text', content_rowid = 'id',
        tokenize = 'porter unicode61'
      );
      CREATE TRIGGER IF NOT EXISTS message_added AFTER INSERT ON message_text BEGIN
        INSERT INTO message_words (rowid, text) VALUES (new.id, new.text);
      END;
      CREATE TRIGGER IF NOT EXISTS message_removed AFTER DELETE ON message_text BEGIN
        INSERT INTO message_words (message_words, rowid, text)
          VALUES ('delete', old.id, old.text);
      END;
      -- How much of each transcript was read.
      CREATE TABLE IF NOT EXISTS searched (
        session TEXT PRIMARY KEY,
        file_bytes INTEGER NOT NULL
      );
      -- What the user deletes is gone from here too, whoever deletes it.
      CREATE TRIGGER IF NOT EXISTS session_removed AFTER DELETE ON sessions BEGIN
        DELETE FROM message_text WHERE session = old.id;
        DELETE FROM searched WHERE session = old.id;
      END;
      INSERT INTO message_words (message_words, rank) VALUES ('secure-delete', 1);
    `);
  }

  /** The conversations of a folder that have changed since they were read. */
  outdated(workspace: string): { id: string; bytes: number }[] {
    return this.index
      .query<{ id: string; bytes: number }, [string]>(
        `SELECT sessions.id, sessions.file_bytes AS bytes
         FROM sessions LEFT JOIN searched ON searched.session = sessions.id
         WHERE workspace = ? AND sessions.file_bytes IS NOT searched.file_bytes`,
      )
      .all(workspace);
  }

  /** Replaces what is known of a conversation. */
  read(id: string, bytes: number, messages: Message[]): void {
    this.index.query("DELETE FROM message_text WHERE session = ?").run(id);
    const add = this.index.query(
      "INSERT INTO message_text (session, position, role, text) VALUES (?, ?, ?, ?)",
    );
    for (const [position, message] of messages.entries()) {
      const text = writtenIn(message);
      if (text) add.run(id, position, message.role, text);
    }
    this.index
      .query("INSERT OR REPLACE INTO searched VALUES (?, ?)")
      .run(id, bytes);
  }

  /**
   * The passages that fit best, by conversation, the best one first. Of the
   * conversation `current`, only messages before `end` count.
   */
  find(
    workspace: string,
    text: string,
    current: { id: string; end: number },
  ): Map<string, Passage[]> {
    const found = new Map<string, Passage[]>();
    for (const query of queriesFor(text)) {
      const rows = this.index
        .query<
          Passage & { session: string },
          [number, string, string, string, number, number]
        >(
          `SELECT session, position, role,
                  snippet(message_words, 0, '', '', '…', ?) AS text
           FROM message_words
           JOIN message_text ON message_text.id = message_words.rowid
           JOIN sessions ON sessions.id = session
           WHERE message_words MATCH ? AND workspace = ?
             AND (session <> ? OR position < ?)
           ORDER BY message_words.rank LIMIT ?`,
        )
        .all(
          PASSAGE_WORDS,
          query,
          workspace,
          current.id,
          current.end,
          MAX_ROWS,
        );
      for (const { session, ...passage } of rows) {
        const passages = found.get(session) ?? [];
        found.set(session, passages);
        if (passages.length < PASSAGES_EACH) passages.push(passage);
      }
      if (found.size > 0) break;
    }
    return found;
  }
}
