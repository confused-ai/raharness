import type { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Basis } from "../knowledge/basis";
import { historyFolder } from "../paths";
import { openDatabase } from "./database";

const VERSION = 1;
const MAX_RESULTS = 2_000;

/** What an agent found out or did, for others that want the same. */
export type StoredResult = {
  /** The same for everything that asks for exactly the same. */
  key: string;
  /** The same for everything that could be answered by the same results. */
  family: string;
  /** The tool or agent that it comes from. */
  source: string;
  /** Empty if it is useful in every folder. */
  workspace: string;
  /** What was asked for, in words that a person can read. */
  intent: string;
  result: string;
  basis: Basis;
  /** Files that were written on the way. */
  artifacts: string[];
  /** When the work began: what it saw can be as old as that. */
  createdAt: number;
  maxAgeMs: number;
  /** The server or plugin whose changes make it worthless. */
  group?: string;
};

export type ResultInfo = Pick<
  StoredResult,
  "source" | "intent" | "createdAt"
> & { uses: number };

type Row = Omit<StoredResult, "basis" | "artifacts" | "group"> & {
  basis: string;
  artifacts: string;
  groupName: string | null;
};

const COLUMNS = `key, family, source, workspace, intent, result, basis, artifacts,
  created_at AS createdAt, max_age_ms AS maxAgeMs, group_name AS groupName`;

function fromRow({ basis, artifacts, groupName, ...row }: Row): StoredResult {
  return {
    ...row,
    basis: JSON.parse(basis) as Basis,
    artifacts: JSON.parse(artifacts) as string[],
    group: groupName ?? undefined,
  };
}

/**
 * The results that all agents of this user share, in every conversation and
 * process. Can be deleted at any time: then the work is done again.
 */
export class KnowledgeStore {
  private readonly database: Database;

  /** The default is outside the project, where sandboxed commands cannot reach it. */
  constructor(folder?: string) {
    const root = historyFolder(folder);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    // ../secrets.ts hides this file name from commands: change them together.
    this.database = openDatabase(join(root, "raharness-knowledge.db"));
    this.exclusively(() => {
      const { user_version: version } = this.database
        .query<{ user_version: number }, []>("PRAGMA user_version")
        .get()!;
      if (version > VERSION)
        throw new Error("The stored results are from a newer version.");
      this.database.exec(`
        CREATE TABLE IF NOT EXISTS results (
          key TEXT PRIMARY KEY,
          family TEXT NOT NULL,
          source TEXT NOT NULL,
          workspace TEXT NOT NULL,
          intent TEXT NOT NULL,
          result TEXT NOT NULL,
          basis TEXT NOT NULL,
          artifacts TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          max_age_ms INTEGER NOT NULL,
          group_name TEXT,
          uses INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS results_family ON results (family, created_at);
        CREATE TABLE IF NOT EXISTS claims (
          key TEXT PRIMARY KEY,
          owner TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        );
        PRAGMA user_version = ${VERSION};
      `);
      this.prune();
    });
  }

  get(key: string): StoredResult | undefined {
    const row = this.database
      .query<Row, [string]>(`SELECT ${COLUMNS} FROM results WHERE key = ?`)
      .get(key);
    return row ? fromRow(row) : undefined;
  }

  /** Newest first. */
  familyOf(family: string, limit: number): StoredResult[] {
    return this.database
      .query<Row, [string, number]>(
        `SELECT ${COLUMNS} FROM results WHERE family = ? ORDER BY created_at DESC LIMIT ?`,
      )
      .all(family, limit)
      .map(fromRow);
  }

  save(stored: StoredResult): void {
    this.exclusively(() => {
      this.database
        .query(
          `INSERT OR REPLACE INTO results
             (key, family, source, workspace, intent, result, basis, artifacts, created_at, max_age_ms, group_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          stored.key,
          stored.family,
          stored.source,
          stored.workspace,
          stored.intent,
          stored.result,
          JSON.stringify(stored.basis),
          JSON.stringify(stored.artifacts),
          stored.createdAt,
          stored.maxAgeMs,
          stored.group ?? null,
        );
      this.prune();
    });
  }

  used(key: string): void {
    this.database
      .query("UPDATE results SET uses = uses + 1 WHERE key = ?")
      .run(key);
  }

  forget(key: string): void {
    this.database.query("DELETE FROM results WHERE key = ?").run(key);
  }

  forgetGroup(group: string): void {
    this.database.query("DELETE FROM results WHERE group_name = ?").run(group);
  }

  /** Returns how many there were. */
  clear(): number {
    return this.exclusively(() => {
      const { count } = this.database
        .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM results")
        .get()!;
      this.database.exec("DELETE FROM results");
      return count;
    });
  }

  /** What agents in this folder could use, newest first. */
  list(workspace: string): ResultInfo[] {
    return this.database
      .query<ResultInfo, [string, number]>(
        `SELECT source, intent, created_at AS createdAt, uses FROM results
         WHERE workspace IN ('', ?) AND created_at + max_age_ms > ?
         ORDER BY created_at DESC, rowid DESC`,
      )
      .all(workspace, Date.now());
  }

  /**
   * Says that this owner does the work now. False if another one is doing it. A
   * claim ends by itself, so that nobody waits for a process that crashed.
   */
  claim(key: string, owner: string, leaseMs: number): boolean {
    const now = Date.now();
    const { changes } = this.database
      .query(
        `INSERT INTO claims (key, owner, expires_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (key) DO UPDATE SET owner = ?2, expires_at = ?3
         WHERE owner = ?2 OR expires_at <= ?4`,
      )
      .run(key, owner, now + leaseMs, now);
    return changes > 0;
  }

  release(key: string, owner: string): void {
    this.database
      .query("DELETE FROM claims WHERE key = ? AND owner = ?")
      .run(key, owner);
  }

  close(): void {
    this.database.close();
  }

  private prune(): void {
    const now = Date.now();
    this.database
      .query("DELETE FROM results WHERE created_at + max_age_ms <= ?")
      .run(now);
    this.database.query("DELETE FROM claims WHERE expires_at <= ?").run(now);
    this.database
      .query(
        `DELETE FROM results WHERE key IN
           (SELECT key FROM results ORDER BY created_at DESC LIMIT -1 OFFSET ?)`,
      )
      .run(MAX_RESULTS);
  }

  private exclusively<T>(action: () => T): T {
    return this.database.transaction(action).immediate();
  }
}
