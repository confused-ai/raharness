import { mkdir, readdir, realpath, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { hideSecrets } from "../secrets";
import { bothEnds, joinEnds } from "./output";

/** What is kept from the start on, for the file with the full output. */
const MAX_SAVED_CHARS = 5_000_000;
/**
 * What is kept of the end when the output is longer than that: more than is
 * shown, so that a secret that starts before the shown part is recognized.
 */
const MAX_END_CHARS = 40_000;

const OUTPUT_FOLDER = ".harness/output";
const OUTPUT_FILE = /^(stdout|stderr)-[0-9a-f]{8}\.txt$/;
const SAVED_OUTPUT = /\.harness\/output\/(?:stdout|stderr)-[0-9a-f]{8}\.txt/g;
const KEPT_FILES = 20;

export type OutputName = "stdout" | "stderr";

function countNewlines(text: string): number {
  let count = 0;
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1))
    count++;
  return count;
}

/** What a command printed. Takes the same memory for 10 MB as for 10 GB. */
export class CapturedOutput {
  private start = "";
  private end = "";
  private chars = 0;
  private newlines = 0;

  constructor(private readonly name: OutputName) {}

  add(text: string): void {
    this.chars += text.length;
    this.newlines += countNewlines(text);
    const room = MAX_SAVED_CHARS - this.start.length;
    if (room > 0) this.start += text.slice(0, room);
    if (text.length <= room) return;
    this.end += text.slice(Math.max(0, room));
    // Not at every call, so that each character is copied only a few times.
    if (this.end.length > MAX_END_CHARS * 2)
      this.end = this.end.slice(-MAX_END_CHARS);
  }

  get length(): number {
    return this.chars;
  }

  /** What was kept of it, without secrets: the first 5 MB and the end. */
  get kept(): string {
    return [this.start, this.end].filter(Boolean).map(hideSecrets).join("\n");
  }

  /**
   * Everything without secrets, or the first and the last lines if that is more
   * than `maxChars`. The rest is then in a file, which the text names.
   */
  async show(maxChars: number, workspace: string): Promise<string> {
    // Secrets are hidden first: half a secret would not be recognized.
    const start = hideSecrets(this.start);
    const isWhole = this.end === "";
    if (isWhole && start.length <= maxChars) return start;

    const { first, last } = bothEnds(
      start,
      maxChars,
      isWhole ? start : hideSecrets(this.end),
    );
    const newlines = isWhole ? countNewlines(start) : this.newlines;
    const from = countNewlines(first) + 1;
    const to = newlines - countNewlines(last);
    const areLines = first.endsWith("\n") && to >= from;
    const leftOut = areLines
      ? `lines ${from} to ${to} are`
      : `${(this.chars - first.length - last.length).toLocaleString("en")} characters are`;
    const path = await saveOutput(workspace, this.name, start);
    const where = path
      ? ` ${isWhole ? "Everything" : "The first 5 MB"} is in ${path}: use read_file${areLines ? ` with offset ${from}` : ""} or search_files on it.`
      : "";
    return joinEnds(first, `${leftOut} not shown here.${where}`, last);
  }
}

/** Returns the path in the workspace, or undefined if it could not be saved. */
async function saveOutput(
  workspace: string,
  name: OutputName,
  text: string,
): Promise<string | undefined> {
  const folder = resolve(workspace, OUTPUT_FOLDER);
  try {
    await mkdir(folder, { recursive: true });
    // A command could have put a link there, to make us write somewhere else.
    if ((await realpath(folder)) !== folder) return undefined;
    const file = `${name}-${crypto.randomUUID().slice(0, 8)}.txt`;
    await Bun.write(join(folder, file), text);
    await deleteOldFiles(folder);
    return `${OUTPUT_FOLDER}/${file}`;
  } catch {
    return undefined;
  }
}

/** Whether the files that a result names are all still there. */
export async function savedOutputExists(result: string): Promise<boolean> {
  const paths = result.match(SAVED_OUTPUT) ?? [];
  const found = await Promise.all(
    paths.map((path) => Bun.file(resolve(process.cwd(), path)).exists()),
  );
  return !found.includes(false);
}

async function deleteOldFiles(folder: string): Promise<void> {
  const names = (await readdir(folder)).filter((name) =>
    OUTPUT_FILE.test(name),
  );
  if (names.length <= KEPT_FILES) return;
  const files = await Promise.all(
    names.map(async (name) => {
      const path = join(folder, name);
      return { path, savedAt: (await stat(path)).mtimeMs };
    }),
  );
  files.sort((a, b) => b.savedAt - a.savedAt);
  for (const { path } of files.slice(KEPT_FILES)) await rm(path);
}

/** Passes on the text of a stream until it ends or `stop` resolves. */
export async function readPipe(
  stream: ReadableStream<Uint8Array>,
  stop: Promise<void>,
  onText: (text: string) => void,
): Promise<void> {
  const reader = stream.getReader();
  const cancel = () => reader.cancel().catch(() => undefined);
  // This ends a waiting read. Racing each read against `stop` would keep all
  // that was ever read in memory, until `stop` resolves.
  void stop.then(cancel);
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      onText(decoder.decode(value, { stream: true }));
    }
    onText(decoder.decode());
  } finally {
    await cancel();
  }
}

/**
 * How many characters each of two outputs may have. Neither can push out the
 * other, and what one does not need goes to the other.
 */
export function shareLimit(
  maxChars: number,
  stdoutChars: number,
  stderrChars: number,
): { stdout: number; stderr: number } {
  const stderr = Math.min(
    stderrChars,
    Math.max(Math.floor(maxChars / 3), maxChars - stdoutChars),
  );
  return { stdout: maxChars - stderr, stderr };
}
