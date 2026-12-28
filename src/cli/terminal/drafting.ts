import { withoutControls } from "../../printable";
import type { Glimpse, ToolUseBlock } from "../../types";
import { wrapWords } from "./style";

/** Enough to find what a call acts on. */
const HEAD_CHARS = 2_000;
/** Enough for the lines that are shown. */
const TAIL_CHARS = 1_200;
const LINES_SHOWN = 3;
const THOUGHT_LINES = 2;
/** Smaller inputs are written at once; showing them would only flicker. */
const SHORTEST_SHOWN = 120;

/** A string in JSON, also one that is not finished. */
const STRING = String.raw`"((?:[^"\\]|\\.)*)`;
const BODY = /"(?:content|command|new_text|code|markdown)"\s*:\s*"/g;
/** What a document is made of, such as the headings of slides. */
const PARTS = new RegExp(
  String.raw`"(?:title|heading|text)"\s*:\s*${STRING}`,
  "g",
);

/** The value of a field that has arrived completely. */
function field(json: string, name: string): string | undefined {
  const found = new RegExp(`"${name}"\\s*:\\s*${STRING}"`).exec(json);
  return found ? unescaped(found[1]) : undefined;
}

const unescaped = (text: string): string =>
  text.replace(/\\(u[\da-fA-F]{4}|.)/g, (_, code: string) =>
    code === "n"
      ? "\n"
      : code === "t"
        ? "  "
        : code === "r"
          ? ""
          : code.length > 1
            ? String.fromCharCode(parseInt(code.slice(1), 16))
            : code,
  );

export type DraftedCall = {
  /** With as much of its input as is known by now. */
  call: ToolUseBlock;
  /** How much has been written. */
  lines: number;
  chars: number;
  /** The last lines of it. */
  latest: string[];
};

/** What a model is working on, before there is a reply or a call to show. */
export class Drafting {
  private thought = "";
  private id: string | undefined;
  private name = "";
  private head = "";
  private tail = "";
  private chars = 0;
  private breaks = 0;
  /** The last chunk ended in the middle of an escape. */
  private escaped = false;

  add(glimpse: Glimpse): void {
    if (glimpse.kind === "thought") {
      this.thought += glimpse.text;
      // Only the paragraph that is being thought.
      const end = this.thought.trimEnd();
      this.thought = this.thought.slice(end.lastIndexOf("\n") + 1);
      // Cut seldom, so that the lines do not move with every word.
      if (this.thought.length > TAIL_CHARS)
        this.thought = this.thought.slice(-TAIL_CHARS / 2);
      return;
    }
    if (glimpse.id !== this.id) {
      this.clear();
      this.id = glimpse.id;
      this.name = glimpse.name;
    }
    const { chunk } = glimpse;
    this.chars += chunk.length;
    for (const letter of chunk) {
      if (this.escaped && letter === "n") this.breaks++;
      this.escaped = !this.escaped && letter === "\\";
    }
    if (this.head.length < HEAD_CHARS)
      this.head = (this.head + chunk).slice(0, HEAD_CHARS);
    this.tail = (this.tail + chunk).slice(-TAIL_CHARS);
  }

  clear(): void {
    this.thought = "";
    this.id = undefined;
    this.head = this.tail = "";
    this.chars = this.breaks = 0;
    this.escaped = false;
  }

  /** The end of the latest thought, in a few lines. */
  thoughtLines(width: number): string[] {
    const text = withoutControls(this.thought)
      .replace(/\*\*|`|^#+\s*/g, "")
      .trim();
    return text ? wrapWords(text, width).split("\n").slice(-THOUGHT_LINES) : [];
  }

  /** The call that is being written, if it takes long enough to be seen. */
  get drafted(): DraftedCall | undefined {
    if (this.id === undefined || this.chars < SHORTEST_SHOWN) return undefined;
    const input: Record<string, string> = {};
    for (const name of ["path", "description", "command"]) {
      const value = field(this.head, name) ?? field(this.tail, name);
      if (value !== undefined) input[name] = value;
    }
    return {
      call: { type: "tool_use", id: this.id, name: this.name, input },
      lines: this.breaks + 1,
      chars: this.chars,
      latest: this.latest(),
    };
  }

  private latest(): string[] {
    if (this.name === "create_document") {
      const parts = [...this.tail.matchAll(PARTS)];
      if (parts.length > 0)
        return parts
          .slice(-LINES_SHOWN)
          .map(([, text]) => withoutControls(unescaped(text)));
    }
    const start = [...this.tail.matchAll(BODY)].at(-1);
    // Far into a long body, its beginning is no longer in the tail.
    if (!start && this.breaks === 0) return [];
    const body = start
      ? this.tail.slice(start.index + start[0].length)
      : this.tail;
    return unescaped(body)
      .split("\n")
      .filter((line) => line.trim())
      .slice(-LINES_SHOWN)
      .map((line) => withoutControls(line));
  }
}
