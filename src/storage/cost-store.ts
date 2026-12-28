import type { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DayCosts } from "../agent/spending";
import { errorMessage } from "../errors";
import { logEvent } from "../logger";
import { costsFile } from "../paths";
import type { Usage } from "../usage";
import { openDatabase } from "./database";

const KEPT_DAYS = 400;

/** By the user's clock, as a limit for a day should start again overnight. */
export function dayOf(time: Date): string {
  const two = (value: number): string => String(value).padStart(2, "0");
  return `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())}`;
}

/** What was spent on each day, shared by every harness and task of this user. */
export class CostStore implements DayCosts {
  private readonly database: Database;

  constructor(
    file = costsFile(),
    private readonly now: () => Date = () => new Date(),
  ) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.database = openDatabase(file);
    this.database.exec(
      "CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, dollars REAL NOT NULL)",
    );
    const oldest = new Date(this.now());
    oldest.setDate(oldest.getDate() - KEPT_DAYS);
    this.database.query("DELETE FROM days WHERE day < ?").run(dayOf(oldest));
  }

  add({ cost }: Usage): void {
    if (!cost) return;
    try {
      this.database
        .query(
          "INSERT INTO days VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET dollars = dollars + excluded.dollars",
        )
        .run(dayOf(this.now()), cost);
    } catch (error) {
      // The reply is already paid for, so it must not be lost over this.
      logEvent("warn", "costs.not_saved", "harness", {
        error: errorMessage(error),
      });
    }
  }

  get today(): number {
    return this.since(dayOf(this.now()));
  }

  get thisMonth(): number {
    return this.since(`${dayOf(this.now()).slice(0, 8)}01`);
  }

  close(): void {
    this.database.close();
  }

  private since(day: string): number {
    const row = this.database
      .query<{ sum: number | null }, [string]>(
        "SELECT SUM(dollars) AS sum FROM days WHERE day >= ?",
      )
      .get(day);
    return row?.sum ?? 0;
  }
}
