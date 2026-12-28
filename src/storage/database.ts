import { Database } from "bun:sqlite";
import { closeSync, openSync } from "node:fs";

/** Opens a file that only this user can read, and that several processes can use. */
export function openDatabase(file: string): Database {
  closeSync(openSync(file, "a", 0o600));
  const database = new Database(file);
  database.exec(
    "PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON;",
  );
  return database;
}
