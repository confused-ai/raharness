import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** The entries of a JSON file, none if it is missing or broken. */
export function readEntries(file: string): [string, unknown][] {
  try {
    const saved: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Object.entries(saved ?? {});
  } catch {
    return [];
  }
}

/** Never leaves half a file behind. With mode 0o600, only the user can read it. */
export function writeEntries(
  file: string,
  entries: Record<string, unknown>,
  mode?: number,
): void {
  mkdirSync(dirname(file), { recursive: true });
  const draft = `${file}.${process.pid}.tmp`;
  writeFileSync(draft, `${JSON.stringify(entries, null, 2)}\n`, { mode });
  renameSync(draft, file);
}
