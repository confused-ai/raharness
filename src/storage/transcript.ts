import {
  closeSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  openSync,
  rmSync,
  writeSync,
} from "node:fs";
import { errorCode } from "../errors";
import type { Conversation, Message, ToolResultBlock } from "../types";
import { noUsage, type Usage } from "../usage";
import type { Snapshot } from "./file-history";

/** The result of a call that was running when the harness stopped. */
export const INTERRUPTED =
  "[Interrupted: the harness stopped while this call was running, so its result is unknown. It may have taken effect. Check before you repeat it.]";

const CONFLICT = "Another process changed or deleted it.";
const NEWLINE = 0x0a;

/** Another process added to the transcript, so this one must not write to it. */
export class ChangedElsewhere extends Error {
  constructor() {
    super(CONFLICT);
  }
}

type SessionLine = {
  type: "session";
  ts: number;
  version: 1;
  id: string;
  workspace: string;
  copiedCount?: number;
};
type MessageLine = { type: "message"; ts: number } & Message;
type SummaryLine = {
  type: "summary";
  ts: number;
  text?: string;
  summarizedCount: number;
};
type CheckpointLine = {
  type: "checkpoint";
  ts: number;
  /** Fewer than before if the user has undone the latest ones. */
  messageCount: number;
  undone?: true;
  usage: Usage;
  branch?: string;
};

/**
 * A step whose tools have started: the messages since the last checkpoint, up to
 * the reply with the calls. Replaced by the next checkpoint, so it only counts if
 * the harness stopped before the step was complete.
 */
type StepLine = {
  type: "step";
  ts: number;
  messages: Message[];
  usage: Usage;
};
/** A call of the latest step that has finished. */
type ResultLine = { type: "result"; ts: number; result: ToolResultBlock };

/**
 * The conversation and the files as they were before a message was answered.
 * `before` is missing if nothing could change files, and `after` until the
 * answer is complete.
 */
export type UndoPoint = Pick<Conversation, "summary" | "summarizedCount"> & {
  ts: number;
  messageCount: number;
  /** How many of the user's messages the harness knew, see `Session.typed`. */
  typedCount: number;
  before?: Snapshot;
  after?: Snapshot;
  /** Why the files cannot be brought back. */
  problem?: string;
};
/** Counts from when it is written. Replaces one with the same message count. */
type UndoPointLine = { type: "undo-point" } & UndoPoint;

/**
 * One line of a transcript. Each save appends its new messages and ends with a
 * checkpoint. After the last checkpoint only an unfinished step and undo points
 * count; other lines there were cut off.
 */
export type TranscriptLine =
  | SessionLine
  | MessageLine
  | SummaryLine
  | CheckpointLine
  | StepLine
  | ResultLine
  | UndoPointLine;

export type Transcript = {
  conversation: Conversation;
  /** The latest is the last. */
  undoPoints: UndoPoint[];
  workspace: string;
  branch?: string;
  createdAt: number;
  updatedAt: number;
  /** How many of the messages a checkpoint covers. The rest was recovered. */
  savedCount: number;
  /** Where the last checkpoint ends, or what counts after it. */
  validBytes: number;
};

/** The end of a transcript file, as this process last saw it. */
export type FileEnd = Pick<Transcript, "validBytes"> & { fileBytes: number };

/** The lines of a file and where each ends. Leaves out a last line that was cut off. */
function* completeLines(
  file: Buffer,
): Generator<{ line: TranscriptLine | undefined; end: number }> {
  let start = 0;
  for (
    let newline = file.indexOf(NEWLINE);
    newline >= 0;
    newline = file.indexOf(NEWLINE, start)
  ) {
    const text = file.toString("utf8", start, newline);
    start = newline + 1;
    let line: TranscriptLine | undefined;
    try {
      line = JSON.parse(text) ?? undefined;
    } catch {
      // Reported by the caller, but only if a complete save follows.
    }
    yield { line, end: start };
  }
}

function messageIn(line: MessageLine): Message {
  const { type, ts, ...message } = line;
  return message;
}

type UnfinishedStep = {
  line: StepLine;
  results: Map<string, ToolResultBlock>;
  validBytes: number;
};

/** Drops the points of messages from `messageCount` on; they are in order. */
export function dropUndoPoints(
  points: { messageCount: number }[],
  messageCount: number,
): void {
  while (points.length > 0 && points.at(-1)!.messageCount >= messageCount)
    points.pop();
}

/** Every call needs a result, or no model accepts the conversation again. */
function recoveredMessages({ line, results }: UnfinishedStep): Message[] {
  const reply = line.messages.at(-1);
  if (reply?.role !== "assistant") return [];
  const calls = reply.content.filter((block) => block.type === "tool_use");
  return [
    ...line.messages,
    {
      role: "user",
      content: calls.map(
        ({ id }) =>
          results.get(id) ?? {
            type: "tool_result",
            tool_use_id: id,
            is_error: true,
            content: INTERRUPTED,
          },
      ),
    },
  ];
}

/** Whether the conversation ends with calls whose results were lost. */
export function wasInterrupted({ messages }: Conversation): boolean {
  const content = messages.at(-1)?.content;
  return (
    Array.isArray(content) &&
    content.some(
      (block) => block.type === "tool_result" && block.content === INTERRUPTED,
    )
  );
}

/** Returns undefined if the file holds neither a complete save nor a started step. */
export function parseTranscript(file: Buffer): Transcript | undefined {
  const messages: Message[] = [];
  let header: SessionLine | undefined;
  let summary: SummaryLine | undefined;
  let lastSave:
    | {
        header: SessionLine;
        checkpoint: CheckpointLine;
        summary: SummaryLine | undefined;
        validBytes: number;
      }
    | undefined;
  let step: UnfinishedStep | undefined;
  const undoPoints: UndoPoint[] = [];
  let lineNumber = 0;
  let damagedLine: number | undefined;

  for (const { line, end } of completeLines(file)) {
    lineNumber++;
    if (line?.type === "session") header = line;
    else if (line?.type === "message") messages.push(messageIn(line));
    else if (line?.type === "summary") summary = line;

    if (!line || !header) damagedLine ??= lineNumber;
    if (damagedLine === undefined && line?.type === "step")
      step = { line, results: new Map(), validBytes: end };
    else if (damagedLine === undefined && line?.type === "result" && step) {
      step.results.set(line.result.tool_use_id, line.result);
      step.validBytes = end;
    } else if (damagedLine === undefined && line?.type === "undo-point") {
      const { type, ...point } = line;
      dropUndoPoints(undoPoints, point.messageCount);
      undoPoints.push(point);
      const latest = step ?? lastSave;
      if (latest) latest.validBytes = end;
    }
    if (line?.type !== "checkpoint") continue;
    if (line.undone && line.messageCount < messages.length)
      messages.length = line.messageCount;
    dropUndoPoints(undoPoints, line.messageCount);
    if (line.messageCount !== messages.length) damagedLine ??= lineNumber;
    // Never guess: continuing with missing messages could lose the rest.
    if (damagedLine !== undefined)
      throw new Error(`The transcript is damaged at line ${damagedLine}.`);
    lastSave = { header: header!, checkpoint: line, summary, validBytes: end };
    step = undefined;
  }
  header = lastSave?.header ?? header;
  if (!header || (!lastSave && !step)) return undefined;

  const savedCount = lastSave?.checkpoint.messageCount ?? 0;
  messages.length = savedCount;
  if (step) messages.push(...recoveredMessages(step));
  return {
    conversation: {
      messages,
      summary: lastSave?.summary?.text,
      summarizedCount: lastSave?.summary?.summarizedCount ?? 0,
      // The model, tools or system prompt may have changed since, which would
      // make the saved thinking invalid.
      thinkingFrom: messages.length,
      usage: step?.line.usage ?? lastSave?.checkpoint.usage ?? noUsage(),
      copiedCount: header.copiedCount,
    },
    undoPoints,
    workspace: header.workspace,
    branch: lastSave?.checkpoint.branch,
    createdAt: header.ts,
    updatedAt: step?.line.ts ?? lastSave?.checkpoint.ts ?? header.ts,
    savedCount,
    validBytes: step?.validBytes ?? lastSave?.validBytes ?? 0,
  };
}

/**
 * Adds to the end of a transcript, all or nothing. Without a known end, the file
 * must not exist yet. Returns the new file size.
 */
export function appendToTranscript(
  path: string,
  lines: TranscriptLine[],
  known: FileEnd | undefined,
): number {
  const data = Buffer.from(
    lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
  );
  let file: number;
  try {
    // Conversations can hold private data: only the owner may read them.
    file = openSync(path, known ? "r+" : "wx", 0o600);
  } catch (error) {
    const isConflict = ["ENOENT", "EEXIST"].includes(errorCode(error) ?? "");
    throw isConflict ? new Error(CONFLICT) : error;
  }
  try {
    if (known && fstatSync(file).size !== known.fileBytes)
      throw new ChangedElsewhere();
    const start = known?.validBytes ?? 0;
    try {
      ftruncateSync(file, start);
      for (let written = 0; written < data.length;)
        written += writeSync(
          file,
          data,
          written,
          data.length - written,
          start + written,
        );
      fsyncSync(file);
    } catch (error) {
      ftruncateSync(file, start);
      if (!known) rmSync(path, { force: true });
      throw error;
    }
    return start + data.length;
  } finally {
    closeSync(file);
  }
}
