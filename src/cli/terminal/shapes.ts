/**
 * What the agent works on, seen from far away: only how long the lines are and
 * what kind they are. The octopus has the real file, change or output next to
 * it, not just any picture of one.
 */

import type { ToolUseBlock } from "../../types";
import { commandOutput } from "./tool-text";

export type Tone =
  | "plain"
  /** Where something starts, such as a function or a chapter. */
  | "head"
  | "comment"
  | "added"
  | "removed"
  | "good"
  | "bad"
  | "command";

/** A line, in characters. */
export type Shape = { indent: number; length: number; tone: Tone };

/** More than can be shown while a call is shown. */
const MAX_SHAPES = 48;
const MAX_CHARS = 20_000;

const HEAD =
  /^(export|import|from|function|class|def|fn|func|type|interface|const \w+ = (async )?\(|#+ |@|package|public|private|test\(|describe\()/;
const COMMENT = /^(\/\/|\/\*|\*|# |--|<!--)/;
const BAD =
  /\b(error|errors|failed|failure|fatal|exception|panic|traceback)\b|✗|✘|\(fail\)/i;
const NOTHING_BAD = /\b(0|no) (errors?|fail(ed|ures?)?)\b/i;
const GOOD = /\b(pass|passed|ok|success|successful|done|built)\b|✓|✔/i;

const codeTone = (text: string): Tone =>
  COMMENT.test(text) ? "comment" : HEAD.test(text) ? "head" : "plain";

const outputTone = (text: string): Tone =>
  BAD.test(text) && !NOTHING_BAD.test(text)
    ? "bad"
    : GOOD.test(text)
      ? "good"
      : "plain";

function shapes(
  text: string,
  toneOf: (text: string) => Tone,
  /** Whether the end matters more than the beginning. */
  fromEnd = false,
): Shape[] {
  const part = fromEnd ? text.slice(-MAX_CHARS) : text.slice(0, MAX_CHARS);
  const lines = part.split("\n").filter((line) => line.trim() !== "");
  return (fromEnd ? lines.slice(-MAX_SHAPES) : lines.slice(0, MAX_SHAPES)).map(
    (line) => {
      const rest = line.trim();
      const start = line.slice(0, line.indexOf(rest[0]));
      const indent = start.replaceAll("\t", "  ").length;
      return { indent, length: rest.length, tone: toneOf(rest) };
    },
  );
}

type Call = Pick<ToolUseBlock, "name" | "input">;

/** The shapes of a call, as far as it got; undefined if they are not known. */
export function shapesOf(
  { name, input }: Call,
  { latest = [], result }: { latest?: string[]; result?: string } = {},
): Shape[] | undefined {
  const text = (key: string): string => {
    const value = (input as Record<string, unknown> | null)?.[key];
    return typeof value === "string" ? value : "";
  };
  switch (name) {
    case "read_file":
    case "code_map":
      return shapes(result ?? "", codeTone);
    case "search_files":
      // Without the place, which is the same for many of them.
      return shapes(
        (result ?? "").replace(/^[^:\n]+:\d+: ?/gm, ""),
        () => "plain",
      );
    case "edit_file":
      return [
        ...shapes(text("old_text"), () => "removed").slice(0, MAX_SHAPES / 2),
        ...shapes(text("new_text"), () => "added"),
      ];
    case "write_file":
    case "create_document":
      return shapes(text("content"), () => "added");
    case "run_command":
      return [
        ...shapes(text("command"), () => "command").slice(0, 1),
        ...shapes(
          result === undefined ? latest.join("\n") : commandOutput(result),
          outputTone,
          true,
        ),
      ];
    default:
      return undefined;
  }
}

/** Long enough to be a line in the speech bubble. */
const BUBBLE_CHARS = 75;
const BUBBLE_LINES = 3;

/** The last lines of an answer, while it is being written. */
export class Tail {
  shapes: Shape[] = [];

  add(text: string): void {
    for (const char of text) {
      const last = this.shapes.at(-1);
      if (char === "\n" || !last || last.length >= BUBBLE_CHARS) {
        // Blank lines would only leave the bubble empty.
        if (last?.length === 0) continue;
        this.shapes.push({ indent: 0, length: 0, tone: "plain" });
      }
      if (char !== "\n") this.shapes.at(-1)!.length++;
    }
    this.shapes = this.shapes.slice(-BUBBLE_LINES);
  }
}
