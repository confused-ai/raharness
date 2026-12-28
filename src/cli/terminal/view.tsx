import { homedir } from "node:os";
import { relative, resolve } from "node:path";
import { render, useInput, usePaste, type Instance, type Key } from "ink";
import { DELEGATE } from "../../agents/delegate";
import { harnessNote, splitNote } from "../../agent/harness-note";
import { startsTurn } from "../../agent/history";
import { withoutNotes } from "../../agent/notes";
import { documentText, MAX_DOCUMENT_BYTES } from "../../documents/convert";
import { documentFormat } from "../../documents/format";
import { messageText } from "../../message-text";
import { printable, withoutControls } from "../../printable";
import { isSensitivePath } from "../../secrets";
import { gitBranch } from "../../storage/git-branch";
import { resolveReadPath } from "../../tools/workspace-paths";
import { filesIn } from "../../tools/files";
import { partsIn, updateParts } from "../../tools/update-parts";
import { tasksIn, updateTasks, type Task } from "../../tools/update-tasks";
import type {
  Glimpse,
  Message,
  ToolResultBlock,
  ToolUseBlock,
} from "../../types";
import type { Command } from "../commands";
import { GIVE_VERDICT } from "../goal";
import type {
  Approval,
  ApprovalRequest,
  Controls,
  Helper,
  Status,
  UserText,
  View,
} from "../view";
import { Blueprint, type Writer } from "./blueprint";
import { Display } from "./display";
import { Drafting } from "./drafting";
import type { Word } from "./finale";
import type { Placement } from "./graphics";
import { PICTURE_INDENT, pictureBlock } from "./preview";
import { fileLink } from "./links";
import { renderMarkdown, splitFinished } from "./markdown";
import { Mascot, moodFor, OCTO_COMMAND, trickIn, wordAfter } from "./mascot";
import type { Mood } from "./octopus";
import { Prompt, type Sent } from "./prompt";
import type { Detail } from "./props";
import { Question, type Answer } from "./question";
import {
  duration,
  header,
  FRAME_INTERVAL_MS,
  IDLE_INTERVAL_MS,
  stepLine,
  promptWidth,
  renderScreen,
  shortCount,
  spaced,
  taskLines,
  usableWidth,
  userText,
  type Activity,
  type ScreenState,
  type Size,
} from "./screen";
import { summaryLines } from "./tiles";
import { shapesOf, Tail } from "./shapes";
import { Signals } from "./signals";
import {
  hang,
  hasFineBlocks,
  plainText,
  style,
  terminal,
  truncate,
  wrapExactly,
  wrapWords,
} from "./style";
import {
  callDetails,
  callDoing,
  callQuestion,
  callTitle,
  changesFile,
  changesSomething,
  explores,
  outcomeOf,
  madePath,
  madePicture,
  pathOf,
  plural,
  resultText,
  type Outcome,
} from "./tool-text";

const MAX_LISTED_FILES = 20_000;
const MAX_MESSAGES_SHOWN = 8;
/** How often a reply that is being written is drawn again. */
const TEXT_INTERVAL_MS = 50;
const CALM_PICTURE_INTERVAL_MS = 50;
const ROWS_BELOW_PICTURE = 8;
/** A long list takes long to read again, so that is then done less often. */
const TEXT_REST = 8;
const HINT_MS = 2_000;
/** Changes that follow each other this quickly are drawn together. */
const DRAW_MS = 10;
/** The window has its new size when it did not change for this long. */
const RESIZE_MS = 150;
/** Shorter work that only looked at things ends without a summary. */
const LONG_WORK_MS = 5_000;
/** Most calls take no time at all, but it should be seen what they do. */
const CALL_SHOWN_MS = 1_300;
/** Quicker calls do not say how long they took. */
const LONG_CALL_MS = 1_000;
/** The work line would flicker if it named every quick call. */
const SHORTEST_DOING_MS = 400;
const MAX_EXPLORED_LISTED = 8;
const MAX_DOING_WIDTH = 60;
const MAX_THOUGHT_WIDTH = 72;
const QUIT_HINT = "Press ctrl+c again to quit.";

const MAX_MADE_LISTED = 5;
/** Longer without a key, and the user has probably not been looking. */
const AWAY_FROM_PARTS_MS = 120_000;
/** Commands after which the parts of this conversation mean nothing. */
const LEAVES_CONVERSATION = /^\/(new|clear|resume|fork)\b/i;

const isWriter = (name: string): name is Writer =>
  name === "create_document" || name === "write_file";

/** Calls that the user sees in another way. */
const HIDDEN_CALLS = new Set([
  DELEGATE,
  GIVE_VERDICT,
  updateTasks.definition.name,
  updateParts.definition.name,
]);

/** Something that was read, as a line and in full. */
type Explored = { title: string; note: string; full: string };
type RunningCall = {
  call: ToolUseBlock;
  startedAt: number;
  /** The last lines it printed. */
  latest: string[];
  detail: Detail;
};
type HelperRow = {
  helper: Helper;
  startedAt: number;
  calls: number;
  latest?: string;
};

const seconds = (): number => performance.now() / 1000;

const callKey = (call: ToolUseBlock, helper?: Helper): string =>
  `${helper?.id ?? ""} ${call.id}`;

const depth = (path: string): number => path.split("/").length;

/** Files that can be named in a message, those close to the current folder first. */
async function listFiles(): Promise<string[]> {
  const folder = process.cwd();
  const files: string[] = [];
  for await (const path of filesIn(folder)) {
    if (!isSensitivePath(path)) files.push(relative(folder, path));
    if (files.length >= MAX_LISTED_FILES) break;
  }
  return files.sort((a, b) => depth(a) - depth(b));
}

function currentFolder(): string {
  const folder = process.cwd();
  const home = homedir();
  const branch = gitBranch(folder);
  const shown =
    folder === home || folder.startsWith(`${home}/`)
      ? `~${folder.slice(home.length)}`
      : folder;
  return printable(branch ? `${shown} (${branch})` : shown, 200);
}

const MARKS: Record<Outcome, string> = { ok: "✓", failed: "✗", declined: "✗" };

function markOf(outcome: Outcome): string {
  const paint =
    outcome === "ok"
      ? style.good
      : outcome === "failed"
        ? style.bad
        : style.warning;
  return paint(MARKS[outcome]);
}

/** Time that a user may have noticed, or nothing. */
function timeSince(startedAt: number | undefined): string {
  const took = startedAt === undefined ? 0 : performance.now() - startedAt;
  return took < LONG_CALL_MS ? "" : duration(took);
}

/** Text that belongs to the step above it, with a line along its side. */
const gutter = (text: string, mark = " "): string =>
  text
    .split("\n")
    .map((line, index) =>
      `${style.dim("│")} ${index === 0 ? mark : " "} ${line}`.trimEnd(),
    )
    .join("\n");

const joined = (...parts: (string | undefined)[]): string =>
  parts.filter(Boolean).join(" · ");

/** Counts what was done, for the line that ends a piece of work. */
class Receipt {
  private readonly read = new Set<string>();
  private readonly changed = new Set<string>();
  private searches = 0;
  private commands = 0;
  private others = 0;
  private failures = 0;
  /** Files that now exist or are different, for the user to open. */
  readonly made = new Set<string>();

  add(call: ToolUseBlock, outcome: Outcome, result: string): void {
    if (outcome === "declined") return;
    if (outcome === "failed") this.failures++;
    const makesFile = changesFile(call) || call.name === "create_media";
    if (outcome === "ok" && makesFile) this.made.add(madePath(call, result));
    if (call.name === "run_command") this.commands++;
    else if (outcome === "failed") return;
    else if (call.name === "read_file") this.read.add(pathOf(call));
    else if (explores(call)) this.searches++;
    else if (changesFile(call)) this.changed.add(pathOf(call));
    else this.others++;
  }

  /** Whether something happened that cannot simply be ignored. */
  get isImportant(): boolean {
    return this.changed.size + this.commands > 0;
  }

  get text(): string {
    const { read, changed, searches, commands, others, failures } = this;
    return joined(
      read.size > 0 ? `read ${plural(read.size, "file")}` : "",
      searches > 0 ? plural(searches, "search", "searches") : "",
      changed.size > 0 ? `changed ${plural(changed.size, "file")}` : "",
      commands > 0 ? `ran ${plural(commands, "command")}` : "",
      others > 0 ? plural(others, "other call") : "",
      failures > 0 ? style.bad(`${failures} failed`) : "",
    );
  }
}

/** Codes that switch something in the terminal, except for "draw at once". */
const MODE_CODES = /\u001b\[(?!\?2026)[?<>=][\d;]*[a-zA-Z]/g;

/**
 * An output for Ink, which only reads the keys here. Its drawing would not
 * survive a window that changes its size, so just the codes it needs for the
 * keys get through. Any text is something that was logged.
 */
function outputForInk(
  stream: NodeJS.WriteStream,
  logged: (text: string) => void,
): NodeJS.WriteStream {
  const write = (chunk: string | Uint8Array, ...rest: unknown[]): boolean => {
    const text =
      typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
    const codes = text.match(MODE_CODES)?.join("") ?? "";
    const log = withoutControls(Bun.stripANSI(text)).trim();
    if (log) logged(log);
    const done = rest.find((value) => typeof value === "function");
    return stream.write(codes, done as (() => void) | undefined);
  };
  return new Proxy(stream, {
    get(target, name) {
      if (name === "write") return write;
      const value: unknown = Reflect.get(target, name, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** The interactive interface. */
export class TerminalView implements View {
  /** Finished while a question is open, which must stay below its details. */
  private held: (string | { block: string })[] = [];
  private readonly display = new Display((codes) =>
    process.stdout.write(codes),
  );
  private readonly ink: Instance;
  private closed = false;
  private drawTimer: ReturnType<typeof setTimeout> | undefined;
  /** Draws what moves by itself. */
  private frameTimer: ReturnType<typeof setTimeout> | undefined;
  /** Where the frame that is being drawn wants a real picture. */
  private picture: Placement | undefined;
  /** Runs while the size of the window is still changing. */
  private resizeTimer: ReturnType<typeof setTimeout> | undefined;

  private readonly prompt = new Prompt(
    listFiles,
    () => this.changed(),
    (text) => this.showHint(text),
  );
  private readonly queued: Sent[] = [];
  private receive: ((message: UserText | undefined) => void) | undefined;
  private readStatus: (() => Status) | undefined;
  /** What was typed before the input box was there. */
  private early: (() => void)[] = [];
  private readonly folder = currentFolder();
  private readonly mascot =
    Bun.env.MASCOT?.trim().toLowerCase() === "off"
      ? undefined
      : new Mascot(seconds);
  /** Until the first message, the header is still moving. */
  private isNew = true;
  /** Something went wrong since the last reply began. */
  private hadProblem = false;
  private work: Omit<NonNullable<ScreenState["work"]>, "doing"> | undefined;
  private receipt = new Receipt();
  /** The agent's own latest call, as the octopus shows it. */
  private lastCall: { mood: Mood; at: number; detail: Detail } | undefined;
  /** What the confetti says, and whether there is a reason for it. */
  private word: Word = "DONE";
  private lastCommandFailed = false;
  /** What the model is thinking or writing, before it shows as more. */
  private readonly drafting = new Drafting();
  /** The end of the answer that is being written. */
  private tail = new Tail();
  /** What the work line says, and since when. */
  private doing = { text: "", since: 0 };
  private hint: string | undefined;
  private hintTimer: ReturnType<typeof setTimeout> | undefined;

  private openText = "";
  /** The part of it that is on the screen, which changes less often. */
  private shownText = "";
  private textIntervalMs = TEXT_INTERVAL_MS;
  private textTimer: ReturnType<typeof setTimeout> | undefined;
  /** Whether the reply that is being written already has its bullet. */
  private hasBullet = false;
  private repliedAnything = false;

  private readonly running = new Map<string, RunningCall>();
  private readonly helpers = new Map<string, HelperRow>();
  private readonly helperProblems = new Set<string>();
  /** The call whose details are the last thing shown. */
  private lastDetails: string | undefined;
  private lastFull: string | undefined;

  /** Not written yet, as the next call may belong to the same block. */
  private explored: Explored[] = [];
  /** Whether the last finished output is a step of the work. */
  private followsStep = false;
  private tasks: Task[] = [];
  private readonly blueprint = new Blueprint();
  /** The request names parts, so they are shown before they change. */
  private namedParts = false;
  /** The reading of the file that was made, to see which parts it has. */
  private checking: Promise<void> | undefined;
  private requestedAt = 0;
  private lastKeyAt = 0;
  private madeAtLastKey = 0;

  private question: Question | undefined;
  private answer: ((answer: Answer | undefined) => void) | undefined;
  private readonly signals = new Signals((codes) =>
    process.stdout.write(codes),
  );

  constructor(private readonly controls: Controls) {
    process.stdout.on("resize", this.onResize);
    const logged = (text: string) => this.show([text]);
    this.ink = render(<Keys view={this} />, {
      stdout: outputForInk(process.stdout, logged),
      stderr: outputForInk(process.stderr, logged),
      exitOnCtrlC: false,
      interactive: true,
      kittyKeyboard: { mode: "auto", flags: ["disambiguateEscapeCodes"] },
    });
    this.draw();
  }

  // Drawing.

  private get isBusy(): boolean {
    const isAsking = this.question !== undefined;
    return (
      !this.readStatus ||
      (this.work !== undefined && !isAsking) ||
      this.mascot?.isMoving(isAsking) === true
    );
  }

  /**
   * The size that is reported is one that the window had a moment ago. A frame
   * for it would be drawn in the wrong place, so nothing is until it settles.
   * Only at the start everything is drawn once more, from the top and without
   * the octopus: the terminal folds each row of it again and again, and would
   * push the finished output out of the window.
   */
  private readonly onResize = (): void => {
    clearTimeout(this.drawTimer);
    clearTimeout(this.frameTimer);
    clearTimeout(this.resizeTimer);
    this.display.resized(this.columns);
    const isFirst = this.resizeTimer === undefined;
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = undefined;
      this.draw();
    }, RESIZE_MS);
    if (isFirst && !this.isNew && this.mascot && this.display.isFolded)
      this.draw();
  };

  private changed(): void {
    if (this.closed || this.resizeTimer) return;
    this.drawTimer ??= setTimeout(this.draw, DRAW_MS);
  }

  private readonly draw = (): void => {
    clearTimeout(this.drawTimer);
    clearTimeout(this.frameTimer);
    this.drawTimer = undefined;
    const { size } = this;
    // The cursor needs a row as well.
    this.picture = undefined;
    const frame = this.screen(size)
      .split("\n")
      .slice(1 - size.rows);
    this.display.draw(frame, size, this.picture);
    if (this.isBusy && !this.resizeTimer)
      this.frameTimer = setTimeout(
        this.draw,
        !this.mascot?.isCalm
          ? FRAME_INTERVAL_MS
          : // Slow movements show their steps in a real picture.
            this.picture
            ? CALM_PICTURE_INTERVAL_MS
            : IDLE_INTERVAL_MS,
      );
  };

  private screen(size: Size): string {
    return renderScreen(
      {
        status: this.readStatus?.(),
        folder: this.folder,
        prompt: this.prompt,
        question: this.question,
        work: this.work && { ...this.work, doing: this.currentDoing() },
        openText: this.shownText,
        startsReply: !this.hasBullet,
        activities: this.activities(),
        thought:
          this.openText || this.running.size > 0
            ? []
            : this.drafting.thoughtLines(MAX_THOUGHT_WIDTH),
        explored: this.explored,
        tasks: this.tasks,
        outline:
          this.blueprint.parts.length > 0
            ? {
                parts: this.blueprint.parts,
                isLive:
                  this.work !== undefined &&
                  (this.blueprint.touched || this.namedParts),
                pointed: this.blueprint.named(this.prompt.draft.text).at(-1),
              }
            : undefined,
        queued: this.queued.map(({ shown }) => shown),
        hint: this.hint,
        octopus: this.mascot && {
          ...this.mascot.now(...this.fitting()),
          word: this.word,
          gaze: this.gaze(),
          busyArms: this.ownCalls.length + this.helpers.size,
          // It has some in a tour, too.
          helpers: this.helpers.size || 3,
        },
        // MASCOT=simple keeps the octopus to block characters.
        graphics:
          terminal.hasGraphics && hasFineBlocks
            ? (picture: Placement) => (this.picture = picture)
            : undefined,
        isNew: this.isNew,
        isResizing: this.resizeTimer !== undefined,
      },
      size,
      seconds(),
    );
  }

  // What the Ink component uses.

  readonly onKey = (input: string, key: Key): void => {
    if (this.closed) return;
    // With the kitty protocol, a key can also report that it was released.
    if (key.eventType === "release") return;
    this.signals.keyPressed();
    this.controls.typing?.();
    this.mascot?.noticed();
    this.sinceLastKey();
    this.prompt.parts = this.blueprint.parts.map(({ name }) => name);
    if (key.ctrl && input === "c") this.interrupted();
    else if (key.ctrl && input === "o") this.showFull();
    else if (key.ctrl && input === "s") this.sendNow();
    else if (this.question) {
      if (key.escape) this.stop();
      else {
        const answer = this.question.key(input, key);
        if (answer) this.answer?.(answer);
      }
    } else if (!this.readStatus) this.early.push(() => this.onKey(input, key));
    else if (key.tab && key.shift) this.controls.nextMode();
    else if (key.escape && !this.prompt.canClose) this.stop();
    else if (key.ctrl && input === "d" && this.prompt.isEmpty)
      this.receive?.(undefined);
    else if (key.upArrow && this.prompt.isEmpty && this.queued.length > 0)
      this.prompt.set(this.queued.pop()!.shown);
    else {
      const sent = this.prompt.key(input, key, promptWidth(this.columns));
      if (sent) this.send(sent);
    }
    this.changed();
  };

  readonly onPaste = (text: string): void => {
    if (this.question) this.question.paste(text);
    else if (this.readStatus) this.prompt.paste(text);
    else this.early.push(() => this.onPaste(text));
    this.changed();
  };

  // What the rest of the CLI uses; see View.

  open(
    commands: Command[],
    status: () => Status,
    earlierMessages: () => string[],
  ): void {
    this.commandsChanged(commands);
    this.readStatus = status;
    this.mascot?.perform("wave", true);
    this.signals.setTitle(this.windowTitle());
    for (const repeat of this.early.splice(0)) repeat();
    // After the first drawing, as many files may have to be read.
    setTimeout(() => this.prompt.rememberEarlier(earlierMessages()));
  }

  commandsChanged(commands: Command[]): void {
    this.prompt.commands = this.mascot ? [...commands, OCTO_COMMAND] : commands;
  }

  message(signal?: AbortSignal): Promise<UserText | undefined> {
    if (this.closed) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const cancel = (): void => this.receive?.(undefined);
      this.receive = (message) => {
        this.receive = undefined;
        if (message && LEAVES_CONVERSATION.test(message.text))
          this.blueprint.clear();
        signal?.removeEventListener("abort", cancel);
        resolve(message);
      };
      signal?.addEventListener("abort", cancel, { once: true });
      // A command is not a message to the agent, so it comes alone.
      const next = this.sentMeanwhile() ?? this.takeQueued(1);
      if (next) this.receive(next);
      this.changed();
    });
  }

  sentMeanwhile(): UserText | undefined {
    const command = this.queued.findIndex(({ text }) => text.startsWith("/"));
    return this.takeQueued(command < 0 ? this.queued.length : command);
  }

  /** Takes the oldest messages out of the queue, as one. */
  private takeQueued(count: number): UserText | undefined {
    const taken = this.queued.splice(0, count);
    if (taken.length === 0) return undefined;
    this.finishText();
    this.flushExplored();
    for (const { shown } of taken) this.commitUser(withoutControls(shown));
    this.changed();
    return {
      text: this.withParts(taken.map(({ text }) => text).join("\n\n")),
      attachments: taken.flatMap(({ attachments }) => attachments),
    };
  }

  async approve(
    { call, reason, helper, scope }: ApprovalRequest,
    signal: AbortSignal,
  ): Promise<Approval> {
    await this.showCall(call, helper);
    const choices = [
      "Yes",
      ...(scope
        ? [`Yes, and don't ask again for ${scope} until you quit`]
        : []),
      "No",
    ];
    const answer = await this.ask(callQuestion(call), reason, choices, signal);
    // The time that the user took is not the time of the call.
    const running = this.running.get(callKey(call, helper));
    if (running) running.startedAt = performance.now();
    return answer && answer.choice < choices.length - 1
      ? { approved: true, always: answer.choice === 1 }
      : { approved: false, feedback: answer?.text ?? "" };
  }

  async allowed(call: ToolUseBlock, helper?: Helper): Promise<void> {
    // The title in the result says enough about anything but a change.
    if (changesFile(call)) await this.showCall(call, helper);
  }

  choose(
    title: string,
    choices: string[],
    signal: AbortSignal,
  ): Promise<Answer | undefined> {
    return this.ask(title, "", choices, signal);
  }

  note(text: string): void {
    this.commitText(text);
  }

  problem(text: string): void {
    this.hadProblem = true;
    this.commitText(text, style.warning);
  }

  conversationOpened(messages: Message[]): void {
    this.keepHeader();
    const texts = messages.flatMap((message) => {
      // Reports of checks have the user's role, but the user did not write them.
      if (message.role === "user" && !startsTurn(message)) return [];
      const text = withoutNotes(messageText(message)).trim();
      return text ? [{ role: message.role, text: withoutControls(text) }] : [];
    });
    for (const { role, text } of texts)
      if (role === "user") this.prompt.remember(text);
    this.restoreParts(messages);
    const hidden = texts.length - MAX_MESSAGES_SHOWN;
    if (hidden > 0)
      this.commit(style.dim(`  … ${hidden} earlier messages not shown`));
    for (const { role, text } of texts.slice(-MAX_MESSAGES_SHOWN))
      if (role === "user") this.commitUser(text);
      else this.commitReply(text, true);
  }

  workStarted(tokens: () => number, cost?: () => string | undefined): void {
    this.keepHeader();
    this.mascot?.workStarted();
    this.hadProblem = false;
    this.lastCall = undefined;
    this.word = "DONE";
    this.lastCommandFailed = false;
    this.work = { startedAt: performance.now(), tokens, cost, stopping: false };
    this.drafting.clear();
    this.blueprint.request();
    this.requestedAt = this.lastKeyAt = Date.now();
    this.madeAtLastKey = this.blueprint.count("done", "checked");
    this.receipt = new Receipt();
    this.doing = { text: "", since: 0 };
    this.signals.setTitle(this.windowTitle());
    this.changed();
  }

  workStopping(answersNext = false): void {
    if (this.work) this.work.stopping = true;
    this.answer?.(undefined);
    this.changed();
    if (answersNext) return;
    const waiting = this.queued.splice(0).map(({ shown }) => shown);
    if (waiting.length > 0) {
      const typed = this.prompt.draft.text;
      this.prompt.set([...waiting, ...(typed ? [typed] : [])].join("\n"));
    }
  }

  workEnded(): void {
    this.finishText();
    this.blueprint.stop();
    // The parts say what the tasks said.
    if (this.blueprint.touched) this.tasks = [];
    else this.commitTasks();
    if (this.work) {
      const { startedAt, tokens, cost, stopping } = this.work;
      const took = performance.now() - startedAt;
      const isWorthNoting = took >= LONG_WORK_MS || this.receipt.isImportant;
      if (isWorthNoting) {
        const end = stopping
          ? "Stopped after"
          : this.hadProblem
            ? "Ended with a problem after"
            : "Done in";
        const text = joined(
          `${end} ${duration(took)}`,
          this.receipt.text,
          tokens() > 0 ? `${shortCount(tokens())} tokens` : "",
          cost?.() ?? "",
        );
        this.commit(style.dim(hang("● ", wrapWords(text, this.width - 2))));
        this.commitMade();
      } else this.flushExplored();
      if (this.blueprint.touched) this.commitParts();
      this.signals.notify("Raharness has finished.");
      const wentWell = !this.work.stopping && !this.hadProblem;
      // An answer to a simple question is no reason for confetti.
      const isReason = isWorthNoting && !this.lastCommandFailed;
      const joy = isReason ? "cheering" : "done";
      this.mascot?.perform(wentWell ? joy : "sad");
    }
    this.work = undefined;
    this.namedParts = false;
    this.drafting.clear();
    this.signals.setTitle(this.windowTitle());
    this.running.clear();
    this.helpers.clear();
    this.helperProblems.clear();
    this.changed();
  }

  replyStarted(): void {
    this.hadProblem = false;
    this.repliedAnything = false;
    this.hasBullet = false;
    this.tail = new Tail();
    this.drafting.clear();
  }

  glimpse(glimpse: Glimpse): void {
    if (glimpse.kind === "call") {
      if (HIDDEN_CALLS.has(glimpse.name)) return;
      if (isWriter(glimpse.name))
        this.blueprint.write(glimpse.id, glimpse.name, glimpse.chunk);
    }
    this.drafting.add(glimpse);
    this.changed();
  }

  replyText(chunk: string): void {
    const text = withoutControls(chunk);
    this.drafting.clear();
    this.openText += text;
    this.tail.add(text);
    this.repliedAnything ||= this.openText.trim() !== "";
    if (this.repliedAnything) this.flushExplored();
    this.textTimer ??= setTimeout(() => {
      this.textTimer = undefined;
      const start = performance.now();
      const { finished, open } = splitFinished(this.openText);
      this.textIntervalMs = Math.max(
        TEXT_INTERVAL_MS,
        (performance.now() - start) * TEXT_REST,
      );
      this.openText = open;
      this.shownText = open;
      this.commitReply(finished);
      this.changed();
    }, this.textIntervalMs);
  }

  replyEnded(_usage: string, notice?: string): void {
    this.finishText();
    if (!this.repliedAnything) this.commit(style.dim("  (no text response)"));
    if (notice) this.problem(notice);
  }

  toolStarted(call: ToolUseBlock, helper?: Helper): void {
    if (!helper) {
      this.finishText();
      this.drafting.clear();
    }
    if (HIDDEN_CALLS.has(call.name)) return;
    if (!helper && isWriter(call.name)) {
      const { path, content } = call.input as Record<string, unknown>;
      if (typeof path === "string" && typeof content === "string")
        this.blueprint.writing(call.id, call.name, path, content);
    }
    if (helper) {
      const row = this.helpers.get(helper.id);
      if (!row) return;
      row.calls++;
      row.latest = callTitle(call, this.width);
    }
    const key = callKey(call, helper);
    const at = performance.now();
    const detail = { id: key, shapes: shapesOf(call) };
    if (!helper) this.lastCall = { mood: moodFor(call), at, detail };
    this.running.set(key, { call, startedAt: at, latest: [], detail });
    this.changed();
  }

  toolOutput(call: ToolUseBlock, latest: string[]): void {
    const running = this.running.get(callKey(call));
    if (!running) return;
    running.latest = latest.map((line) => printable(line, 500));
    running.detail.shapes = shapesOf(call, { latest: running.latest });
    this.changed();
  }

  toolEnded(
    call: ToolUseBlock,
    result: ToolResultBlock,
    helper?: Helper,
  ): void {
    const key = callKey(call, helper);
    const time = timeSince(this.running.get(key)?.startedAt);
    this.running.delete(key);
    const outcome = outcomeOf(call, result);
    if (!HIDDEN_CALLS.has(call.name))
      this.receipt.add(call, outcome, result.content);
    this.word = wordAfter(call, outcome === "ok", result.content, this.word);
    if (!helper && !HIDDEN_CALLS.has(call.name)) {
      if (call.name === "run_command")
        this.lastCommandFailed = outcome === "failed";
      // What came out of it can be seen for a moment.
      this.lastCall = {
        mood: moodFor(call),
        at: performance.now(),
        detail: {
          id: key,
          shapes: shapesOf(call, { result: result.content }),
          outcome: outcome === "ok" ? "good" : "bad",
        },
      };
    }
    if (!helper) this.blueprint.written(call.id, outcome === "ok");
    if (
      !helper &&
      outcome === "ok" &&
      (isWriter(call.name) || call.name === "run_command")
    )
      this.checking = this.checkParts();
    if (!helper && !result.is_error) {
      if (call.name === updateTasks.definition.name) this.updateTasks(call);
      else if (call.name === updateParts.definition.name) {
        const parts = partsIn(call.input);
        if (parts) this.blueprint.declare(parts);
      } else if (explores(call) && this.lastDetails !== key) {
        const { shown } = resultText(call, result, this.width - 4);
        this.explored.push({
          title: callTitle(call, this.width),
          note: joined(shown, time),
          full: withoutControls(splitNote(result.content).output),
        });
        this.changed();
        return;
      }
    }
    if (this.isWorthShowing(call, result, helper)) {
      const { shown, full, isNote } = resultText(call, result, this.width - 4);
      if (full) this.lastFull = full;
      const mark = markOf(outcome);
      if (this.lastDetails === key) {
        const text = time ? `${style.dim(`Took ${time}`)}\n${shown}` : shown;
        this.commitStep(gutter(text, mark), false);
      } else {
        const note = isNote ? joined(shown, time) : time;
        const title = this.title(call, helper, { mark, note });
        this.commitStep(isNote ? title : `${title}\n${gutter(shown)}`);
      }
    }
    if (terminal.hasGraphics && outcome === "ok" && madePicture(call))
      void this.showPicture(madePath(call, result.content));
    this.changed();
  }

  helperStarted(helper: Helper): void {
    this.finishText();
    this.helpers.set(helper.id, {
      helper,
      startedAt: performance.now(),
      calls: 0,
    });
    this.changed();
  }

  helperEnded(helper: Helper, problem?: string): void {
    const row = this.helpers.get(helper.id);
    if (!row) return;
    this.helpers.delete(helper.id);
    const title = stepLine(
      `${markOf(problem ? "failed" : "ok")} ${this.helperTitle(helper)}`,
      this.helperNote(row),
      this.width,
    );
    if (!problem) return this.commitStep(title);
    this.helperProblems.add(problem);
    const text = wrapWords(withoutControls(problem), this.width - 4);
    this.commitStep(`${title}\n${gutter(style.bad(text))}`);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.finishText();
    this.answer?.(undefined);
    clearTimeout(this.hintTimer);
    this.flushExplored();
    this.keepHeader();
    this.closed = true;
    process.stdout.off("resize", this.onResize);
    clearTimeout(this.resizeTimer);
    clearTimeout(this.drawTimer);
    clearTimeout(this.frameTimer);
    this.display.draw([], this.size);
    this.ink.unmount();
    await this.ink.waitUntilExit();
    this.signals.close();
    this.receive?.(undefined);
  }

  // Output.

  private get columns(): number {
    return process.stdout.columns || 80;
  }

  private get size(): Size {
    return { columns: this.columns, rows: process.stdout.rows || 24 };
  }

  private get width(): number {
    return usableWidth(this.columns);
  }

  /** Adds finished output, with a blank line before it. */
  private commit(text: string, before = "\n"): void {
    this.flushExplored();
    const entry = before + text;
    this.lastDetails = undefined;
    this.followsStep = false;
    if (this.closed) console.log(entry);
    else if (this.question) this.held.push(entry);
    else this.show([entry]);
  }

  /** Adds a step of the work, joined by a line to the step before it. */
  private commitStep(text: string, startsBlock = true): void {
    this.flushExplored();
    const before = this.followsStep ? `${style.dim("│")}\n` : "\n";
    this.commit(text, startsBlock ? before : "");
    this.followsStep = true;
  }

  private show(texts: (string | { block: string })[]): void {
    for (const text of texts)
      if (typeof text === "string") this.display.print(text);
      else this.display.printBlock(text.block);
    this.changed();
  }

  /** Shows a picture that was made, below what was last written. */
  private async showPicture(path: string): Promise<void> {
    const margin = this.followsStep ? style.dim("│") : "";
    const block = await pictureBlock(resolve(path), {
      // It leaves room for the input below it.
      room: {
        columns: this.width - PICTURE_INDENT,
        rows: this.size.rows - ROWS_BELOW_PICTURE,
      },
      cell: terminal.cell,
      margin,
    });
    if (!block || this.closed) return;
    this.flushExplored();
    if (this.question) this.held.push({ block });
    else this.show([{ block }]);
  }

  private commitText(text: string, color = (line: string) => line): void {
    this.finishText();
    const lines = wrapWords(withoutControls(text).trim(), this.width - 4);
    this.commit(hang(style.dim("  ⎿ "), color(lines)));
  }

  /** Leaves the header above the conversation, where it no longer moves. */
  private keepHeader(): void {
    if (!this.isNew || !this.readStatus) return;
    this.isNew = false;
    const pose = this.mascot && ({ mood: "wave", age: 1 } as const);
    this.commit(
      header(this.readStatus(), this.folder, this.width, pose, 0).join("\n"),
    );
  }

  private commitUser(text: string): void {
    this.keepHeader();
    this.commit(userText(text, this.width));
  }

  private commitReply(markdown: string, isWhole = false): void {
    if (!markdown.trim()) return;
    const text = renderMarkdown(markdown, this.width - 2);
    this.commit(hang(this.hasBullet && !isWhole ? "  " : "● ", text));
    if (!isWhole) this.hasBullet = true;
  }

  /** Everything written so far is complete, as something else follows. */
  private finishText(): void {
    clearTimeout(this.textTimer);
    this.textTimer = undefined;
    this.textIntervalMs = TEXT_INTERVAL_MS;
    const text = this.openText;
    this.openText = "";
    this.shownText = "";
    this.commitReply(text);
    this.hasBullet = false;
  }

  /** Writes what was read, as one block. */
  private flushExplored(): void {
    const explored = this.explored.splice(0);
    if (explored.length === 0) return;
    this.lastFull =
      explored.length === 1
        ? explored[0].full
        : explored
            .map(({ title, full }) => `${plainText(title)}\n${full.trimEnd()}`)
            .join("\n\n");
    const hidden = explored.length - MAX_EXPLORED_LISTED;
    const lines = explored
      .slice(0, hidden > 1 ? MAX_EXPLORED_LISTED : undefined)
      .map(({ title, note }) =>
        stepLine(`${markOf("ok")} ${title}`, note, this.width),
      );
    if (hidden > 1)
      lines.push(style.dim(`│ … ${hidden} more (ctrl+o to show all)`));
    this.commitStep(spaced(lines).join("\n"));
  }

  /** The files of the work that just ended, each a click away. */
  private commitMade(): void {
    const made = [...this.receipt.made];
    if (made.length === 0) return;
    const lines = made
      .slice(0, MAX_MADE_LISTED)
      .map(
        (path) => `  ${style.accent("↗")} ${fileLink(path, this.width - 4)}`,
      );
    const hidden = made.length - MAX_MADE_LISTED;
    if (hidden > 0) lines.push(style.dim(`    … and ${hidden} more`));
    this.commit(lines.join("\n"), "");
  }

  /** Marks the parts that the file on the disk really has. */
  private async checkParts(): Promise<void> {
    const { file } = this.blueprint;
    if (!file) return;
    try {
      const path = await resolveReadPath(file);
      if (isSensitivePath(file) || isSensitivePath(path)) return;
      const found = Bun.file(path);
      // Only what this request has written, not what was there before.
      if (found.lastModified < this.requestedAt - 1000) return;
      if (found.size > MAX_DOCUMENT_BYTES) return;
      const format = documentFormat(path);
      const text = format
        ? await documentText(format, await found.bytes())
        : await found.text();
      if (this.blueprint.file !== file) return;
      this.blueprint.check(text, file);
      this.changed();
    } catch {
      // Without the file, nothing is marked.
    }
  }

  /** The parts as they ended, once the file has been read. */
  private commitParts(): void {
    const print = (): void => {
      if (this.closed) return;
      const { parts, file } = this.blueprint;
      const lines = summaryLines(parts, file, this.width);
      if (lines.length > 0) this.commit(lines.join("\n"));
    };
    if (this.checking) void this.checking.then(print);
    else print();
    this.checking = undefined;
  }

  /** The parts of a saved conversation can be talked about again. */
  private restoreParts(messages: Message[]): void {
    this.blueprint.clear();
    const call = messages
      .flatMap((message) =>
        message.role === "assistant" ? message.content : [],
      )
      .findLast(
        (block) =>
          block.type === "tool_use" &&
          block.name === updateParts.definition.name,
      );
    const parts = call?.type === "tool_use" && partsIn(call.input);
    if (parts) this.blueprint.declare(parts);
    this.blueprint.request();
  }

  /** Says which parts the numbers in a message mean. */
  private withParts(text: string): string {
    if (/^[/!]/.test(text)) return text;
    const note = this.blueprint.noteFor(text);
    if (!note) return text;
    this.namedParts = true;
    return `${text}\n\n${harnessNote(note)}`;
  }

  /** Back after a while: what has happened to the parts since then. */
  private sinceLastKey(): void {
    const away = Date.now() - this.lastKeyAt;
    const made = this.blueprint.count("done", "checked");
    const needs = this.blueprint.count("needs");
    if (this.work && this.lastKeyAt && away > AWAY_FROM_PARTS_MS) {
      const news = [
        ...(made > this.madeAtLastKey
          ? [`${made - this.madeAtLastKey} done`]
          : []),
        ...(needs > 0 ? [`${needs} ${needs > 1 ? "need" : "needs"} you`] : []),
      ];
      if (news.length > 0)
        this.showHint(`While you were away: ${news.join(", ")}.`);
    }
    this.lastKeyAt = Date.now();
    this.madeAtLastKey = made;
  }

  private updateTasks(call: ToolUseBlock): void {
    this.tasks = tasksIn(call.input) ?? [];
    if (this.tasks.every(({ status }) => status === "done")) this.commitTasks();
  }

  private commitTasks(): void {
    const tasks = this.tasks.splice(0);
    if (tasks.length === 0) return;
    this.commit(
      `${style.accent("●")} ${style.strong("Tasks")}\n${taskLines(tasks, this.width).join("\n")}`,
    );
  }

  private showFull(): void {
    this.flushExplored();
    if (this.lastFull === undefined) {
      this.showHint("No shortened output to show.");
      return;
    }
    this.commit(
      hang("    ", wrapExactly(this.lastFull.trimEnd(), this.width - 4)),
    );
    this.lastFull = undefined;
  }

  private showHint(text: string): void {
    this.hint = text;
    clearTimeout(this.hintTimer);
    this.hintTimer = setTimeout(() => {
      this.hint = undefined;
      this.changed();
    }, HINT_MS);
  }

  private windowTitle(): string {
    const folder = process.cwd().split("/").at(-1) ?? "";
    return printable(`${this.work ? "● " : ""}Raharness - ${folder}`, 80);
  }

  // Tools and helpers.

  /** Shows a call before it runs, with everything needed to judge it. */
  private async showCall(call: ToolUseBlock, helper?: Helper): Promise<void> {
    const title = this.title(call, helper, { showsCommand: false });
    const details = await callDetails(call, title, this.width - 4);
    this.commitStep(details ? `${title}\n${gutter(details)}` : title);
    this.lastDetails = callKey(call, helper);
  }

  private title(
    call: ToolUseBlock,
    helper?: Helper,
    { mark = style.accent("●"), note = "", showsCommand = true } = {},
  ): string {
    const by = helper && `by the ${printable(helper.name)} agent`;
    const title = `${mark} ${callTitle(call, this.width - 2, showsCommand)}`;
    return stepLine(title, joined(by, note), this.width);
  }

  private helperTitle({ name, task }: Helper): string {
    return truncate(
      `${style.strong(`${printable(name)} agent`)}  ${printable(task, 200)}`,
      this.width - 2,
    );
  }

  private helperNote({ calls, startedAt }: HelperRow): string {
    return joined(
      calls > 0 ? plural(calls, "call") : "",
      duration(performance.now() - startedAt),
    );
  }

  private isWorthShowing(
    call: ToolUseBlock,
    { content, is_error: failed }: ToolResultBlock,
    helper?: Helper,
  ): boolean {
    // What a helper reads is a detail; what it changes is not.
    if (helper) return changesSomething(call);
    if (!HIDDEN_CALLS.has(call.name)) return true;
    // Most problems of a helper have been shown when it ended.
    return (
      failed === true &&
      ![...this.helperProblems].some((problem) => content.includes(problem))
    );
  }

  /** What the octopus should do, or nothing if it is free, and with what. */
  private fitting(): [mood?: Mood, detail?: Detail] {
    if (!this.readStatus) return ["starting"];
    if (this.question) return ["asking"];
    if (!this.work) return [];
    if (this.work.stopping) return ["stopping"];
    if (this.helpers.size > 0) return ["delegating"];
    const running = this.ownCalls.at(-1);
    if (running) return [moodFor(running.call), running.detail];
    const drafted = this.drafting.drafted;
    if (drafted) return [moodFor(drafted.call)];
    const last = this.lastCall;
    if (last && performance.now() - last.at < CALL_SHOWN_MS)
      return [last.mood, last.detail];
    return this.openText
      ? ["writing", { shapes: this.tail.shapes }]
      : ["thinking"];
  }

  /** It looks at what is being typed, and otherwise at the user. */
  private gaze(): number {
    if (this.prompt.isEmpty) return 0;
    const width = promptWidth(this.columns);
    return ((this.prompt.draft.cursor % width) / width) * 2 - 1;
  }

  /** The call that the model is still writing, as if it were running. */
  private draftedActivity(): Activity[] {
    const drafted = this.drafting.drafted;
    if (!drafted || this.running.size > 0) return [];
    const { call, lines, chars } = drafted;
    // The tiles show what is being written better than its last lines.
    const latest =
      isWriter(call.name) && this.blueprint.touched ? [] : drafted.latest;
    return [
      {
        title: callTitle(call, this.width, false),
        note:
          lines > 1
            ? `${plural(lines, "line")} so far`
            : `${shortCount(chars)} characters so far`,
        details: latest.map((line) => printable(line, 500)),
      },
    ];
  }

  private activities(): Activity[] {
    return [
      ...this.draftedActivity(),
      ...this.ownCalls.map(({ call, startedAt, latest }) => ({
        // Right below its details, the title would only repeat them.
        title:
          this.lastDetails === callKey(call)
            ? "Running"
            : callTitle(call, this.width),
        note: timeSince(startedAt),
        details: latest,
      })),
      ...[...this.helpers.values()].map((row) => ({
        title: this.helperTitle(row.helper),
        note: this.helperNote(row),
        details: row.latest ? [row.latest] : [],
      })),
    ];
  }

  /** Those of the main agent; helpers have a line that sums theirs up. */
  private get ownCalls(): RunningCall[] {
    return [...this.running]
      .filter(([key, { call }]) => key === callKey(call))
      .map(([, running]) => running);
  }

  /** Names what is going on, in the words of the user. */
  private currentDoing(): string {
    const isUrgent =
      this.question !== undefined || this.work?.stopping === true;
    const text = truncate(this.nextDoing(), MAX_DOING_WIDTH);
    const time = performance.now();
    if (
      text !== this.doing.text &&
      (isUrgent || time - this.doing.since >= SHORTEST_DOING_MS)
    )
      this.doing = { text, since: time };
    return this.doing.text;
  }

  private nextDoing(): string {
    if (this.work?.stopping) return "Stopping…";
    if (this.question) return "Waiting for your answer";
    const calls = this.ownCalls;
    const helpers = [...this.helpers.values()];
    if (calls.length === 1 && helpers.length === 0)
      return callDoing(calls[0].call);
    if (calls.length > 0)
      return `Running ${calls.length + helpers.length} tools`;
    if (helpers.length === 1)
      return `The ${printable(helpers[0].helper.name)} agent is working`;
    if (helpers.length > 1) return `${helpers.length} agents are working`;
    if (this.openText) return "Writing the answer…";
    const drafted = this.drafting.drafted;
    if (!drafted) return "Thinking…";
    const { path } = drafted.call.input as { path?: string };
    if (path) return `Drafting ${printable(path.split("/").at(-1)!)}…`;
    return drafted.call.name === "run_command"
      ? "Drafting a command…"
      : "Preparing the next step…";
  }

  // Input.

  private send(message: Sent): void {
    this.hint = undefined;
    const trick = this.mascot && trickIn(message.text);
    if (trick) {
      if (trick === "tour") {
        // Next to the name there is no room for what it works with.
        this.keepHeader();
        this.word = "DONE";
        this.mascot!.tour();
      } else this.mascot!.perform(trick);
      return;
    }
    if (!this.receive) {
      this.queued.push(message);
      return;
    }
    this.commitUser(withoutControls(message.shown));
    this.receive({ ...message, text: this.withParts(message.text) });
  }

  /** What was typed does not have to wait until the agent has time for it. */
  private sendNow(): void {
    if (!this.readStatus || this.prompt.canClose) return;
    const sent = this.prompt.send();
    if (sent) this.send(sent);
    if (this.queued.length > 0 && this.work && !this.work.stopping)
      this.controls.answerNext();
  }

  private stop(): void {
    if (this.work && !this.work.stopping) this.controls.interrupt();
  }

  /** Ctrl-C stops the agent, clears the text, or quits when pressed twice. */
  private interrupted(): void {
    if (this.work || !this.readStatus) this.controls.interrupt();
    else if (!this.prompt.isEmpty) this.prompt.set("");
    else if (this.hint === QUIT_HINT) this.controls.interrupt();
    else this.showHint(QUIT_HINT);
  }

  private async ask(
    title: string,
    reason: string,
    choices: string[],
    signal: AbortSignal,
  ): Promise<Answer | undefined> {
    if (signal.aborted || this.closed) return undefined;
    this.finishText();
    this.flushExplored();
    const { promise, resolve } = Promise.withResolvers<Answer | undefined>();
    const decline = () => resolve(undefined);
    signal.addEventListener("abort", decline, { once: true });
    this.answer = resolve;
    this.question = new Question({
      title,
      reason,
      choices,
      preselect: this.prompt.isEmpty,
    });
    this.signals.notify("Raharness needs an answer.");
    this.changed();
    const answer = await promise;
    signal.removeEventListener("abort", decline);
    this.question = undefined;
    this.answer = undefined;
    this.show(this.held.splice(0));
    return answer;
  }
}

/** Shows nothing; it only passes on what is typed. */
function Keys({ view }: { view: TerminalView }) {
  useInput(view.onKey);
  usePaste(view.onPaste);
  return null;
}
