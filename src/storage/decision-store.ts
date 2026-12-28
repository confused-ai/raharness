import type { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { errorMessage } from "../errors";
import { logEvent } from "../logger";
import { decisionsFile } from "../paths";
import { openDatabase } from "./database";

const KEPT_DAYS = 400;
const DAY_MS = 24 * 60 * 60 * 1_000;

/** Whether one tool call was allowed to run, and what decided that. */
export type Decision = {
  folder: string;
  conversation: string;
  requestId: string;
  agent: string;
  tool: string;
  /** The call in one line, without secrets. Empty once its conversation is deleted. */
  summary: string;
  allowed: boolean;
  /** Such as "user", "judge" or "rule: ...". */
  by: string;
};
export type SavedDecision = Decision & { time: number };

type Row = Omit<SavedDecision, "allowed"> & { allowed: number };

export type DecisionQuery = {
  /** Only those of this folder. */
  folder?: string;
  refused?: boolean;
  limit: number;
};

/**
 * What was allowed and refused, for the user to look up. It is in the user's own
 * folder, which neither tools nor commands can write to, so that an agent cannot
 * change what is written about it.
 */
export class DecisionStore {
  private readonly database: Database;

  constructor(
    file = decisionsFile(),
    private readonly now: () => number = Date.now,
    /** The user is told once that decisions are missing; work goes on. */
    private readonly warn: (problem: string) => void = () => undefined,
  ) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.database = openDatabase(file);
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS decisions (
        id INTEGER PRIMARY KEY,
        time INTEGER NOT NULL,
        folder TEXT NOT NULL,
        conversation TEXT NOT NULL,
        requestId TEXT NOT NULL,
        agent TEXT NOT NULL,
        tool TEXT NOT NULL,
        summary TEXT NOT NULL,
        allowed INTEGER NOT NULL,
        by TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS decisions_time ON decisions (time);
      CREATE INDEX IF NOT EXISTS decisions_conversation ON decisions (conversation);
    `);
    this.database
      .query("DELETE FROM decisions WHERE time < ?")
      .run(this.now() - KEPT_DAYS * DAY_MS);
  }

  private hasWarned = false;

  add(decision: Decision): void {
    const { folder, conversation, requestId, agent, tool, summary, by } =
      decision;
    try {
      this.database
        .query(
          `INSERT INTO decisions
            (time, folder, conversation, requestId, agent, tool, summary, allowed, by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          this.now(),
          folder,
          conversation,
          requestId,
          agent,
          tool,
          summary,
          decision.allowed ? 1 : 0,
          by,
        );
    } catch (error) {
      const problem = errorMessage(error);
      logEvent("error", "decisions.not_saved", requestId, { error: problem });
      if (this.hasWarned) return;
      this.hasWarned = true;
      this.warn(`/decisions will not show everything: ${problem}`);
    }
  }

  /** The latest first. */
  list({ folder, refused, limit }: DecisionQuery): SavedDecision[] {
    const conditions = [
      ...(folder === undefined ? [] : ["folder = ?"]),
      ...(refused ? ["allowed = 0"] : []),
    ];
    const where =
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    return this.database
      .query<Row, (string | number)[]>(
        `SELECT time, folder, conversation, requestId, agent, tool, summary, allowed, by
         FROM decisions ${where} ORDER BY id DESC LIMIT ?`,
      )
      .all(...(folder === undefined ? [] : [folder]), limit)
      .map((row) => ({ ...row, allowed: row.allowed === 1 }));
  }

  /**
   * A deleted conversation must not live on in here. That something was decided
   * stays, but not what the call was about.
   */
  forgetCalls(conversation: string): void {
    this.database
      .query("UPDATE decisions SET summary = '' WHERE conversation = ?")
      .run(conversation);
  }

  /** The same for conversations that are deleted because of their age. */
  forgetCallsOlderThan(days: number): void {
    this.database
      .query(
        "UPDATE decisions SET summary = '' WHERE time < ? AND summary <> ''",
      )
      .run(this.now() - days * DAY_MS);
  }

  close(): void {
    this.database.close();
  }
}
