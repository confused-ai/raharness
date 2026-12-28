import { constants } from "node:fs";
import {
  appendFile,
  mkdir,
  open,
  realpath,
  rename,
  stat,
} from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { errorMessage } from "./errors";
import { defaultLogFile, isWithin, userFolder } from "./paths";

type LogLevel = "info" | "warn" | "error";
export type LogDetails = Record<string, string | number | boolean | undefined>;

const MAX_LOG_BYTES = 5_000_000;
const {
  O_APPEND,
  O_CREAT,
  O_NOFOLLOW = 0,
  O_NONBLOCK = 0,
  O_WRONLY,
} = constants;
const IS_LINKED = "it is a link, or not a regular file";

let logFilePath = defaultLogFile();
let queuedLines: string[] = [];
/** Set while lines are being written. */
let writing: Promise<void> | undefined;
let writeFailure: unknown = undefined;

export function configureLogger(path?: string): void {
  if (!path?.trim()) return;
  logFilePath = resolve(process.cwd(), path.trim());
  // A failure was about the file before this one.
  writeFailure = undefined;
}

/** The log and its older file. */
export const logFiles = (): string[] => [logFilePath, `${logFilePath}.1`];

/** Keeps one older file, so that logs cannot grow forever. */
async function rotateLog(path: string): Promise<void> {
  const size = await stat(path).then(
    (details) => details.size,
    () => 0,
  );
  if (size > MAX_LOG_BYTES) await rename(path, `${path}.1`);
}

/** The user's own folder is safe from commands, also if it is in the workspace. */
const isInWorkspace = (path: string): boolean =>
  isWithin(process.cwd(), path) && !isWithin(userFolder(), path);

async function assertRealFolder(path: string): Promise<void> {
  if (!isInWorkspace(path)) return;
  const [workspace, folder] = await Promise.all([
    realpath(process.cwd()),
    realpath(dirname(path)),
  ]);
  if (!isWithin(workspace, folder)) throw new Error(IS_LINKED);
}

/**
 * Commands and whoever made the project can put links in the workspace. The log is
 * written outside the sandbox, so a link could lead it into any file of the user,
 * such as one that a shell runs at its start.
 */
async function appendToLog(path: string, lines: string): Promise<void> {
  if (!isInWorkspace(path)) return appendFile(path, lines, "utf8");
  await assertRealFolder(path);
  const flags = O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW | O_NONBLOCK;
  const file = await open(path, flags, 0o600);
  try {
    // The folder could have been swapped for a link just before.
    await assertRealFolder(path);
    const [opened, named] = await Promise.all([file.stat(), stat(path)]);
    const isSame = opened.dev === named.dev && opened.ino === named.ino;
    if (!isSame || !opened.isFile()) throw new Error(IS_LINKED);
    await file.appendFile(lines, "utf8");
  } finally {
    await file.close();
  }
}

/** Writes in batches: lines that arrive during a write go out together next. */
async function writeQueuedLines(): Promise<void> {
  while (queuedLines.length > 0) {
    // It can be set anew meanwhile.
    const path = logFilePath;
    try {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await assertRealFolder(path);
      await rotateLog(path);
    } catch (error) {
      writeFailure ??= error;
    }
    const lines = queuedLines.join("");
    queuedLines = [];
    try {
      await appendToLog(path, lines);
    } catch (error) {
      writeFailure ??= error;
    }
  }
  writing = undefined;
}

export function logEvent(
  level: LogLevel,
  event: string,
  requestId: string,
  details: LogDetails = {},
): void {
  const record = {
    timestamp: new Date().toISOString(),
    level,
    event,
    request_id: requestId,
    ...details,
  };
  queuedLines.push(`${JSON.stringify(record)}\n`);
  writing ??= writeQueuedLines();
}

export async function flushLogs(): Promise<void> {
  await writing;
  if (writeFailure)
    throw new Error(
      `Could not write harness log '${logFilePath}': ${errorMessage(writeFailure)}`,
    );
}
