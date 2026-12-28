/**
 * The parts of what is being made: the sections of a report, the slides of a
 * deck, the sheets of a workbook, the pages of a site or the files of an app.
 * The user sees them by number while the work goes on, and can talk about one.
 */
import { extname } from "node:path";
import type { Parts, PartStatus } from "../../tools/update-parts";

export type PartState =
  | "planned"
  | "working"
  /** Its text is written, but not yet in a file. */
  | "drafted"
  | "done"
  /** Read back from the file. */
  | "checked"
  | "needs";

/** What is in a part, as far as its text tells. */
export type PartKind =
  "title" | "text" | "bullets" | "table" | "chart" | "picture" | "code";

export type Part = {
  name: string;
  state: PartState;
  note?: string;
  kind?: PartKind;
};

export type Heading = { name: string; kind: PartKind };

/** With fewer headings or files, it is not worth showing part by part. */
const FEWEST_PARTS = 3;
/** As many as update_parts takes. */
const MOST_PARTS = 60;
/** More text than any document that a model writes in one call. */
const MOST_DRAFT_CHARS = 200_000;

const STATES: Record<PartStatus, PartState> = {
  pending: "planned",
  in_progress: "working",
  done: "done",
  needs_user: "needs",
};

/** For telling that two names are the same. */
const same = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const withoutMarks = (text: string): string =>
  text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`|~~|\s+#+\s*$/g, "")
    .trim();

function kindOf(line: string): PartKind {
  if (/^\s*(```|~~~)chart\b/.test(line)) return "chart";
  if (/^\s*\|/.test(line)) return "table";
  if (/^\s*!\[/.test(line)) return "picture";
  if (/^\s*([-*+]|\d+\.)\s/.test(line)) return "bullets";
  return "text";
}

/** The kind that says most about a part wins. */
const WEIGHT: PartKind[] = [
  "title",
  "text",
  "bullets",
  "table",
  "picture",
  "chart",
];

const PAGES = [".html", ".htm"];
const TEXTS = [".md", ".markdown", ".txt", ...PAGES];
const PICTURES = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"];
const TABLES = [".csv", ".tsv", ".xlsx"];
const PROSE = [".docx", ".pdf", ".pptx", ...TEXTS];

const endingOf = (path: string): string => extname(path).toLowerCase();

function kindOfFile(path: string): PartKind {
  const ending = endingOf(path);
  if (PICTURES.includes(ending)) return "picture";
  if (TABLES.includes(ending)) return "table";
  return PROSE.includes(ending) ? "text" : "code";
}

function kindOfTag(line: string): PartKind {
  if (/<(svg|canvas)\b/i.test(line)) return "chart";
  if (/<(img|picture|video)\b/i.test(line)) return "picture";
  if (/<table\b/i.test(line)) return "table";
  if (/<(ul|ol)\b/i.test(line)) return "bullets";
  return "text";
}

/**
 * Reads the # and ## headings of Markdown, which start slides and sheets, or
 * the h1 and h2 headings of a web page.
 */
class HeadingReader {
  readonly headings: Heading[] = [];
  private fence = "";
  /** A line that has not ended. */
  private rest = "";

  constructor(private readonly isPage = false) {}

  add(text: string): void {
    const lines = (this.rest + text).split("\n");
    this.rest = lines.pop()!;
    for (const line of lines)
      if (this.isPage) this.readPage(line);
      else this.read(line);
  }

  private holds(kind: PartKind): void {
    const last = this.headings.at(-1);
    if (last && WEIGHT.indexOf(kind) > WEIGHT.indexOf(last.kind))
      last.kind = kind;
  }

  private start(marked: string): void {
    const name = withoutMarks(marked);
    if (name) this.headings.push({ name, kind: "title" });
  }

  private readPage(line: string): void {
    const found = [...line.matchAll(/<h[12]\b[^>]*>(.*?)<\/h[12]\s*>/gi)];
    for (const [, inner] of found) this.start(inner.replace(/<[^>]*>/g, ""));
    if (found.length === 0 && line.trim()) this.holds(kindOfTag(line));
  }

  private read(line: string): void {
    const marks = /^\s{0,3}(```|~~~)/.exec(line)?.[1];
    if (marks || this.fence) {
      if (marks && !this.fence && kindOf(line) === "chart") this.holds("chart");
      if (marks)
        this.fence = !this.fence
          ? marks
          : marks === this.fence
            ? ""
            : this.fence;
      return;
    }
    const heading = /^\s{0,3}#{1,2}\s+(.+)/.exec(line);
    if (heading) this.start(heading[1]);
    else if (line.trim()) this.holds(kindOf(line));
  }
}

export function headingsIn(text: string, path = ""): Heading[] {
  const reader = new HeadingReader(PAGES.includes(endingOf(path)));
  reader.add(`${text}\n`);
  return reader.headings;
}

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "" };

/** As much of the inside of a JSON string as has arrived whole. */
const STRING_SO_FAR = /(?:[^"\\]+|\\u[\da-fA-F]{4}|\\[^u])*/y;

function unescaped(text: string): string {
  return text.replace(/\\(u[\da-fA-F]{4}|.)/g, (_, code: string) =>
    code.length > 1
      ? String.fromCharCode(parseInt(code.slice(1), 16))
      : (ESCAPES[code] ?? code),
  );
}

/** Where the value of a string field of JSON starts. */
function startOf(json: string, name: string): number | undefined {
  const found = new RegExp(`"${name}"\\s*:\\s*"`).exec(json);
  return found ? found.index + found[0].length : undefined;
}

/** The value of a field that has arrived completely. */
function wholeField(json: string, name: string): string | undefined {
  const start = startOf(json, name);
  if (start === undefined) return undefined;
  STRING_SO_FAR.lastIndex = start;
  const value = STRING_SO_FAR.exec(json)![0];
  return json[start + value.length] === '"' ? unescaped(value) : undefined;
}

/** The calls whose parts are shown. */
export type Writer = "create_document" | "write_file";

/** Where the parts come from, from the most to the least telling. */
type Source = "model" | "document" | "text" | "files";

type Outline = { parts: Part[]; file?: string; source?: Source };

/**
 * A call that writes a file, with its input read as it arrives. Every
 * character is read once, however long the file is.
 */
class Draft {
  reader = new HeadingReader();
  path: string | undefined;
  /** The parts that it changed, as they were; null for one that it added. */
  readonly marks = new Map<Part, PartState | null>();
  /** What it put its own list of parts in place of. */
  replaced: Outline | undefined;
  own: Part[] | undefined;
  /** What has arrived and is not read. */
  private unread = "";
  private where: "before" | "inside" | "after" = "before";
  private read = 0;

  constructor(readonly tool: Writer) {}

  add(chunk: string): void {
    if (this.read > MOST_DRAFT_CHARS) return;
    this.read += chunk.length;
    this.unread += chunk;
    if (this.where === "before") {
      const start = startOf(this.unread, "content");
      if (start === undefined) return;
      this.path = wholeField(this.unread.slice(0, start), "path");
      this.reader = new HeadingReader(
        PAGES.includes(endingOf(this.path ?? "")),
      );
      this.unread = this.unread.slice(start);
      this.where = "inside";
    }
    if (this.where === "inside") {
      STRING_SO_FAR.lastIndex = 0;
      const value = STRING_SO_FAR.exec(this.unread)![0];
      this.reader.add(unescaped(value));
      this.unread = this.unread.slice(value.length);
      if (this.unread.startsWith('"')) {
        this.where = "after";
        // The last line has no line break.
        this.reader.add("\n");
      }
    }
    if (this.where === "after") this.path ??= wholeField(this.unread, "path");
  }
}

export class Blueprint {
  parts: Part[] = [];
  file: string | undefined;
  /** Something happened to it since the user's last request. */
  touched = false;
  /** Of this request; a later one may replace parts from any source. */
  private source: Source | undefined;
  /** The files written for this request. */
  private readonly files = new Map<string, Part>();
  private readonly drafts = new Map<string, Draft>();

  clear(): void {
    this.parts = [];
    this.file = undefined;
    this.request();
  }

  /** The user asked for something new. The parts stay, to be talked about. */
  request(): void {
    this.source = undefined;
    this.files.clear();
    this.drafts.clear();
    this.touched = false;
  }

  /** What the model says the parts are. */
  declare({ file, parts }: Parts): void {
    const before = new Map(this.parts.map((part) => [same(part.name), part]));
    this.parts = parts.map(({ name, status, note }) => {
      const known = before.get(same(name));
      const state = STATES[status];
      return {
        name,
        state:
          state === "done" && known?.state === "checked" ? "checked" : state,
        ...(state === "needs" && note && { note }),
        ...(known?.kind && { kind: known.kind }),
      };
    });
    this.file = file ?? this.file;
    this.source = "model";
    this.touched = true;
  }

  /** More of the input of a call that writes a file. */
  write(id: string, tool: Writer, chunk: string): void {
    const draft = this.draftOf(id, tool);
    draft.add(chunk);
    this.startFile(draft);
    this.fill(draft, draft.reader.headings, false);
  }

  /** The call has its whole input. For models that do not send it in pieces. */
  writing(id: string, tool: Writer, path: string, content: string): void {
    const draft = this.draftOf(id, tool);
    draft.path = path;
    this.startFile(draft);
    this.fill(draft, headingsIn(content, path), true);
  }

  /** The call has ended. */
  written(id: string, made: boolean): void {
    const draft = this.drafts.get(id);
    if (!draft) return;
    this.drafts.delete(id);
    if (made) {
      for (const part of [...draft.marks.keys(), ...(draft.own ?? [])])
        if (part.state === "drafted" || part.state === "working")
          part.state = "done";
      return;
    }
    for (const [part, before] of draft.marks) {
      if (before !== null) part.state = before;
      else {
        this.files.delete(part.name);
        this.parts = this.parts.filter((each) => each !== part);
      }
    }
    if (draft.replaced && this.parts === draft.own)
      ({
        parts: this.parts,
        file: this.file,
        source: this.source,
      } = draft.replaced);
  }

  /** The work has stopped, also in the middle of writing. */
  stop(): void {
    for (const id of [...this.drafts.keys()]) this.written(id, false);
    // Nothing is being worked on once the work has ended, whatever was said.
    for (const part of this.parts) {
      if (part.state === "working") part.state = "planned";
    }
  }

  private draftOf(id: string, tool: Writer): Draft {
    let draft = this.drafts.get(id);
    if (!draft) this.drafts.set(id, (draft = new Draft(tool)));
    return draft;
  }

  /** Several new files, such as of an app, are its parts. */
  private startFile({ tool, path, marks }: Draft): void {
    if (tool !== "write_file" || !path) return;
    let part = this.files.get(path);
    if (part) {
      if (marks.has(part)) return;
      marks.set(part, part.state);
    } else {
      part = { name: path, state: "planned", kind: kindOfFile(path) };
      this.files.set(path, part);
      marks.set(part, null);
      if (this.source === "files" && this.parts.length < MOST_PARTS)
        this.parts.push(part);
    }
    part.state = "working";
    if (
      this.source !== "model" &&
      this.source !== "document" &&
      this.source !== "files" &&
      this.files.size >= FEWEST_PARTS
    ) {
      this.parts = [...this.files.values()].slice(0, MOST_PARTS);
      this.source = "files";
      this.file = undefined;
    }
    if (this.source === "files") this.touched = true;
  }

  /** Marks the parts that a file has so far; the last may go on. */
  private fill(draft: Draft, headings: Heading[], complete: boolean): void {
    const { tool, path } = draft;
    if (headings.length === 0) return;
    // Code has no headings, only comments that look like them.
    if (tool === "write_file" && !TEXTS.includes(endingOf(path ?? ""))) return;
    const stateOf = (at: number): PartState =>
      !complete && at === headings.length - 1 ? "working" : "drafted";

    if (this.source === "model") {
      if (path && this.file && path !== this.file) return;
      // The headings need not be worded as the parts were.
      const byPlace = tool === "create_document" || path === this.file;
      const names = this.parts.map(({ name }) => same(name));
      const claimed = new Set<number>();
      headings.forEach(({ name, kind }, at) => {
        const named = names.indexOf(same(name));
        const index =
          named >= 0 ? named : byPlace && !claimed.has(at) ? at : -1;
        const part = this.parts[index];
        if (!part) return;
        claimed.add(index);
        part.kind = kind;
        if (part.state === "needs") return;
        if (!draft.marks.has(part)) draft.marks.set(part, part.state);
        part.state = stateOf(at);
      });
      this.file ??= path;
    } else {
      if (headings.length < FEWEST_PARTS) return;
      if (
        tool === "write_file" &&
        (this.files.size > 1 || this.source === "document")
      )
        return;
      if (this.parts !== draft.own)
        draft.replaced = {
          parts: this.parts,
          file: this.file,
          source: this.source,
        };
      this.parts = draft.own = headings
        .slice(0, MOST_PARTS)
        .map(({ name, kind }, at) => ({ name, kind, state: stateOf(at) }));
      this.source = tool === "create_document" ? "document" : "text";
      this.file = path;
    }
    this.touched = true;
  }

  /** Marks the parts whose names are headings in the finished file. */
  check(text: string, path: string): void {
    // A PDF keeps no headings, so there every line may be one.
    const headings =
      endingOf(path) === ".pdf"
        ? text.split("\n").map((name) => ({ name, kind: undefined }))
        : headingsIn(text, path);
    const found = new Map(
      headings.map(({ name, kind }) => [
        same(name.replace(/^(Slide \d+:?|Sheet:)\s*/, "")),
        kind,
      ]),
    );
    for (const part of this.parts) {
      if (part.state === "needs" || !found.has(same(part.name))) continue;
      part.state = "checked";
      part.kind ??= found.get(same(part.name));
      this.touched = true;
    }
  }

  count(...states: PartState[]): number {
    return this.parts.filter(({ state }) => states.includes(state)).length;
  }

  /** The numbers that a message names, such as 7 for "#7". */
  named(message: string): number[] {
    const numbers = [...message.matchAll(/(?<![\w/])#(\d+)\b/g)].map(
      ([, digits]) => Number(digits),
    );
    return [...new Set(numbers)].filter((number) => this.parts[number - 1]);
  }

  /** Tells the model which parts a message means by their numbers. */
  noteFor(message: string): string | undefined {
    const numbers = this.named(message);
    if (numbers.length === 0) return undefined;
    const list = numbers
      .map((number) => `#${number} is "${this.parts[number - 1].name}"`)
      .join(", ");
    return `In the outline that the user sees${this.file ? ` of ${this.file}` : ""}, ${list}.`;
  }
}
