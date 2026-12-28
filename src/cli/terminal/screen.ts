import chalk from "chalk";
import { version } from "../../../package.json";
import { printable } from "../../printable";
import type { Task } from "../../tools/update-tasks";
import { MODES, type Mode } from "../permissions";
import type { Status } from "../view";
import type { Part } from "./blueprint";
import { cursorRow, rowsOf, type Draft } from "./editor";
import { renderOpen } from "./markdown";
import {
  drawOctopus,
  LARGE,
  octopusFace,
  octopusPixels,
  SMALL,
  STAGE,
  TRICKS,
  type Octopus,
} from "./octopus";
import type { Placement } from "./graphics";
import type { Prompt } from "./prompt";
import type { Question } from "./question";
import { color, fill, hang, shine, style, truncate, wrapWords } from "./style";
import { theme } from "./theme";
import { outlineLines } from "./tiles";

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPINNER_SECONDS = 0.1;
/** Smooth, and still little work, as only what has changed is written. */
export const FRAME_INTERVAL_MS = 33;
/** While it only waits, where everything moves slowly. */
export const IDLE_INTERVAL_MS = 80;
const MAX_MENU_ROWS = 8;
const MAX_QUEUED_SHOWN = 3;
const METER_CELLS = 8;
const QUEUE_KEYS = "↑ to edit · ctrl+s to send now";
const MAX_TASKS_SHOWN = 6;
const MAX_EXPLORED_SHOWN = 4;
const MIN_WIDTH = 20;
/** Kept for the input box, the menu and what is running, before tasks are shown. */
const MIN_ROWS_FOR_REST = 11;
/** The part of these that is below the tasks. */
const MIN_ROWS_BELOW = 6;
/** Room for the line that says what a question is about. */
const ROWS_ABOVE_QUESTION = 4;
/** Smaller windows show the face of the octopus only, above the input. */
const MIN_ROWS_FOR_OCTOPUS = 24;
/** Room below the octopus in the header: the input, and some folded lines. */
const ROWS_TO_SPARE = 7;
const MIN_WIDTH_FOR_OCTOPUS = 60;
/** Free columns to the right of the octopus. */
const EDGE_COLUMNS = 10;
/** Beside its props, lines should still have room to say what is going on. */
const MIN_WIDTH_BESIDE_STAGE = 44;
const MAX_CONFETTI_COLUMNS = 120;
const BESIDE = "  ";
const PLACEHOLDER = "Ask anything, then press enter";
const SEARCH_PLACEHOLDER = "Search earlier messages";

const MODE_COLORS: Record<Mode, (text: string) => string> = {
  manual: style.good,
  plan: style.calm,
  edits: style.special,
  auto: style.warning,
};

const SHORTCUTS: [keys: string, what: string][] = [
  ["enter", "send your message; a working agent reads it after its step"],
  ["ctrl+s", "send it now: the agent stops what it does"],
  ["shift+tab", "change the mode: what runs without asking you"],
  ["esc", "stop the agent"],
  ["ctrl+c", "stop the agent, or clear the text; twice to quit"],
  ["/", "choose a command, such as /model, /effort or /settings"],
  ["@", "choose a file to mention"],
  ["#", "talk about one part of what is being made, such as #3"],
  ["ctrl+v", "add a copied image or file; you can also drop files here"],
  ["\\ enter", "start a new line (also shift+enter, option+enter, ctrl+j)"],
  ["up, down", "edit a waiting message, or go through earlier ones"],
  ["ctrl+r", "search earlier messages"],
  ["ctrl+o", "show the last shortened output in full"],
];

const FIRST_STEPS =
  "Type what you want done. / for commands, @ for files, ? for all keys.";

/** A tool call, or a helper that works on a task of its own. */
export type Activity = {
  title: string;
  /** What came of it, or how long it has been running. */
  note?: string;
  /** What it printed or did last. */
  details?: string[];
};

export type ScreenState = {
  /** Undefined until everything is loaded. */
  status?: Status;
  folder: string;
  prompt: Prompt;
  question?: Question;
  work?: {
    startedAt: number;
    tokens: () => number;
    cost?: () => string | undefined;
    stopping: boolean;
    /** What is going on, such as "Running bun test". */
    doing: string;
  };
  /** The part of a reply that can still change. */
  openText: string;
  /** Whether it starts the reply, so that it gets a bullet. */
  startsReply: boolean;
  activities: Activity[];
  /** The end of what the model is thinking about. */
  thought?: string[];
  /** What the agent read and searched just now. */
  explored: Activity[];
  tasks: Task[];
  /** The parts of what is being made. */
  outline?: {
    parts: Part[];
    /** They belong to the work that goes on. */
    isLive: boolean;
    /** The number that the user is typing about. */
    pointed?: number;
  };
  queued: string[];
  /** Shown in place of the status line. */
  hint?: string;
  /** Undefined when the user does not want to see it. */
  octopus?: Octopus;
  /** With it, the octopus is a real picture, which the frame leaves room for. */
  graphics?: (picture: Placement) => void;
  /** Then the place of the octopus stays empty, see onResize in the view. */
  isResizing?: boolean;
  /** Nothing was asked yet, so the header can still move. */
  isNew?: boolean;
};

export type Size = { columns: number; rows: number };

/** The last column stays free: some terminals wrap when it is used. */
export const usableWidth = (columns: number): number =>
  Math.max(columns - 1, MIN_WIDTH);

/** Width of the text in the input box, after the arrow and with room for the cursor. */
export const promptWidth = (columns: number): number =>
  usableWidth(columns) - 3;

export function duration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export const shortCount = (count: number): string =>
  count < 1000
    ? String(count)
    : count < 1_000_000
      ? `${(count / 1000).toFixed(1)}k`
      : `${(count / 1_000_000).toFixed(1)}M`;

/** The part of a list around the selected item that fits. */
function visible<T>(
  items: T[],
  selected: number,
  limit: number,
): [number, T[]] {
  const start = Math.max(
    0,
    Math.min(selected - Math.floor(limit / 2), items.length - limit),
  );
  return [start, items.slice(start, start + limit)];
}

/** Lines of a text field, with the cursor drawn in it. */
function fieldLines(draft: Draft, width: number, limit: number): string[] {
  const { text, cursor } = draft;
  const rows = rowsOf(text, width);
  const current = cursorRow(rows, draft);
  const [first, shown] = visible(rows, current, limit);
  return shown.map(({ start, end }, index) => {
    if (first + index !== current) return text.slice(start, end);
    const under =
      cursor < end ? String.fromCodePoint(text.codePointAt(cursor)!) : " ";
    return (
      text.slice(start, cursor) +
      chalk.inverse(under) +
      text.slice(cursor + (cursor < end ? under.length : 0), end)
    );
  });
}

/** Puts the octopus to the right of some lines, with its feet at the bottom. */
function beside(lines: string[], picture: string[], width: number): string[] {
  const height = Math.max(picture.length, lines.length);
  const room = width - Bun.stringWidth(picture[0]);
  const above = (part: string[], row: number): string =>
    part[row - (height - part.length)] ?? "";
  return Array.from({ length: height }, (_, row) => {
    const right = above(picture, row);
    const left = above(lines, row);
    return right ? fill(left, room) + right : left;
  });
}

const besideWidth = (width: number, { columns }: typeof SMALL): number =>
  width - columns - BESIDE.length;

/** With few colors it would only be a green blob. */
const hasRoomFor = ({ columns }: typeof SMALL, width: number): boolean =>
  color.level >= 2 && width >= MIN_WIDTH_FOR_OCTOPUS - SMALL.columns + columns;

/** The input below a line, with the octopus looking over it. */
function promptLines(
  { draft, isSearching }: Prompt,
  columns: number,
  limit: number,
  face: string,
  /** What is used, to stand at the right. */
  facts: string,
): string[] {
  const width = promptWidth(columns);
  const placeholder = isSearching ? SEARCH_PLACEHOLDER : PLACEHOLDER;
  const lines = draft.text
    ? fieldLines(draft, width, limit)
    : [
        chalk.inverse(placeholder[0]) +
          style.dim(truncate(placeholder, width).slice(1)),
      ];
  const full = usableWidth(columns);
  const input = hang(
    style.accent(isSearching ? "? " : "› "),
    lines.join("\n"),
  ).split("\n");
  // Beside the text if they fit, and else in the line above it, so that the
  // input never moves while one types.
  const isBeside =
    input.length === 1 &&
    Bun.stringWidth(input[0]) + Bun.stringWidth(facts) + 3 <= full;
  if (isBeside && facts)
    input[0] = fill(input[0], full - Bun.stringWidth(facts)) + facts;
  const end = [
    ...(face ? [style.accent(face)] : []),
    ...(isBeside || !facts ? [] : [facts]),
  ].join("  ");
  const rule = end
    ? `${style.dim("─".repeat(Math.max(full - Bun.stringWidth(end) - 4, 0)))} ${end} ${style.dim("──")}`
    : style.dim("─".repeat(full));
  return [truncate(rule, full), ...input];
}

/** Shows the user's own messages apart from everything else. */
export function userText(text: string, width: number): string {
  const bar = style.accent("▌ ");
  const lines = wrapWords(text, width - 3).split("\n");
  const { tints } = theme;
  return lines
    .map((line) =>
      tints ? tints.user(fill(bar + line, width)) : bar + style.strong(line),
    )
    .join("\n");
}

const blank = ({ columns, rows }: typeof SMALL): string[] =>
  Array<string>(rows).fill(" ".repeat(columns));

/** The name, and what is used where, next to the octopus if there is room. */
export function header(
  status: Status | undefined,
  folder: string,
  width: number,
  octopus: Octopus | undefined,
  time: number,
  isLow = false,
  /** Leaves the place of the octopus empty, for a real picture. */
  isBlank = false,
): string[] {
  const facts = status
    ? [
        [shortModel(status.model), ...status.settings].join(" · "),
        `${status.agent} agent · ${status.tools} tools`,
        folder,
      ]
    : ["Starting…"];
  const name = `${style.strong("Raharness")} ${style.dim(`v${version}`)}`;
  const lines = [name, ...facts.map((fact) => style.dim(fact))];
  if (octopus && !isLow && hasRoomFor(SMALL, width))
    return (isBlank ? blank(SMALL) : drawOctopus(octopus, time, SMALL)).map(
      (row, index) =>
        truncate(row + BESIDE + (["", ...lines][index] ?? ""), width),
    );
  const mark = octopus ? octopusFace(octopus, time) : "●";
  return hang(`${style.accent(mark)} `, lines.join("\n"))
    .split("\n")
    .map((line) => truncate(line, width));
}

/** The list of tasks. Shows those around the current one if there is no room. */
export function taskLines(
  tasks: Task[],
  width: number,
  limit = tasks.length,
): string[] {
  const current = tasks.findIndex(({ status }) => status !== "done");
  const [, shown] = visible(tasks, Math.max(current, 0), limit);
  return shown.map(({ task, status }) => {
    const text = printable(task, 200);
    return truncate(
      status === "done"
        ? `  ${style.good("✓")} ${style.dim(text)}`
        : status === "in_progress"
          ? `  ${style.accent("▸")} ${style.strong(text)}`
          : `  ${style.dim("○")} ${text}`,
      width,
    );
  });
}

function menuLines(
  { menu, selected }: Prompt,
  width: number,
  limit: number,
): string[] {
  const [first, shown] = visible(menu, selected, limit);
  const labelWidth = Math.min(
    Math.max(...shown.map(({ label }) => Bun.stringWidth(label))) + 2,
    Math.ceil(width * 0.7),
  );
  return shown.map(({ label, description }, index) => {
    const isSelected = first + index === selected;
    const name = truncate(printable(label, 500), labelWidth - 1);
    const space = " ".repeat(Math.max(labelWidth - Bun.stringWidth(name), 1));
    const line = isSelected
      ? style.accent(`❯ ${name}${space}${description}`)
      : `  ${name}${space}${style.dim(description)}`;
    return truncate(line, width);
  });
}

const keyLines = (keys: [string, string][], width: number): string[] =>
  keys.map(([key, what]) =>
    truncate(`  ${style.accent(key.padEnd(10))} ${what}`, width),
  );

function questionLines(
  question: Question,
  width: number,
  limit: number,
): string[] {
  const { title, reason, choices, selected, feedback, isWriting } = question;
  const lines = choices.flatMap((choice, index) => {
    const isSelected = index === selected;
    const start = `${isSelected ? "❯" : " "} ${index + 1}. `;
    if (isSelected && isWriting) {
      const label = `${start}${choice}: `;
      const field = feedback.text
        ? fieldLines(feedback, width - label.length, 1)[0]
        : chalk.inverse(" ") + style.dim("what to do instead (optional)");
      return [truncate(style.accent(label) + field, width)];
    }
    const text = hang(start, wrapWords(choice, width - start.length));
    return (isSelected ? style.accent(text) : text).split("\n");
  });
  const heading = truncate(style.strong(title), width);
  // The line, two blank ones, the footer and the one above the question.
  const room = limit - lines.length - 6;
  if (room < 0) return [heading, ...lines];
  const footer = style.dim(
    truncate(
      `press 1-${choices.length}, or ↑↓ and then enter · esc stops the agent`,
      width,
    ),
  );
  const reasonLines = reason ? wrapWords(reason, width).split("\n") : [];
  const shownReason =
    room > 0 && reasonLines.length > room
      ? [
          ...reasonLines.slice(0, room - 1),
          truncate(`${reasonLines[room - 1]} …`, width),
        ]
      : reasonLines.slice(0, room);
  return [
    style.warning("─".repeat(width)),
    heading,
    ...shownReason.map((line) => style.dim(line)),
    "",
    ...lines,
    "",
    footer,
  ];
}

/** A line with something short after it that stays visible. */
function noted(text: string, note: string, width: number): string {
  if (!note) return truncate(text, width);
  const room = width - Bun.stringWidth(note) - 2;
  return room < 8
    ? truncate(text, width)
    : `${truncate(text, room)}  ${style.dim(note)}`;
}

/** The results of steps end here, as they are hard to follow further away. */
const STEP_WIDTH = 84;

/** One step of the work, with what came of it at the right. */
export function stepLine(title: string, note: string, width: number): string {
  if (!note) return truncate(title, width);
  const room = Math.min(width, STEP_WIDTH) - Bun.stringWidth(note) - 2;
  return noted(fill(title, room), note, width);
}

/** Steps with room between them, so that their badges do not touch. */
export const spaced = (steps: string[]): string[] =>
  steps.flatMap((step, index) =>
    index === 0 ? [step] : [style.dim("│"), step],
  );

/** What was just read, what is running now, and what that has printed. */
function activityLines(
  explored: Activity[],
  running: Activity[],
  frame: string,
  width: number,
  limit: number,
): string[] {
  const line = (mark: string, { title, note = "" }: Activity) =>
    stepLine(`${mark} ${title}`, note, width);
  const done = explored
    .slice(-MAX_EXPLORED_SHOWN)
    .map((each) => line(style.good("✓"), each));
  const titles = running.map((each) => line(style.accent(frame), each));
  if (titles.length > limit)
    return limit < 1
      ? []
      : [
          ...titles.slice(0, limit - 1),
          style.dim(`  … ${running.length} running in all`),
        ];
  // What runs matters most, then what it prints, then what is over.
  let room = limit - titles.length;
  const steps = titles.map((title, index) => {
    const details = (running[index].details ?? []).slice(-room || Infinity);
    room -= details.length;
    return [
      title,
      ...details.map((text) => truncate(style.dim(`  │ ${text}`), width)),
    ].join("\n");
  });
  const all = [...(room > 0 ? done.slice(-room) : []), ...steps];
  const lines = spaced(all).join("\n").split("\n");
  // In a low window, seeing more matters more.
  return lines.length <= limit ? lines : all.join("\n").split("\n");
}

function workLine(
  {
    startedAt,
    tokens,
    cost,
    stopping,
    doing,
  }: NonNullable<ScreenState["work"]>,
  frame: string,
  time: number,
  width: number,
): string {
  const used = tokens();
  const details = [
    duration(performance.now() - startedAt),
    ...(used > 0 ? [`${shortCount(used)} tokens`] : []),
    ...(cost?.() ? [cost()!] : []),
    stopping ? "ctrl+c to quit" : "esc to stop",
  ].join(" · ");
  const room = width - 2 - Bun.stringWidth(details) - 2;
  const label = truncate(doing, room < 12 ? width - 2 : room);
  return noted(
    `${style.accent(frame)} ${shine(label, (time / 1.6) % 1)}`,
    details,
    width,
  );
}

/** Without the region and the maker, as in "global.anthropic.claude-…". */
const shortModel = (model: string): string =>
  model.replace(/^(?:[a-z]+\.)+(?=[a-z])/, "");

/** How full the conversation is, to be seen at a glance. */
function contextMeter(context: number): string {
  const cells = Math.ceil(context * METER_CELLS);
  const full = Math.min(Math.max(cells, 1), METER_CELLS);
  const bar = "▰".repeat(full) + "▱".repeat(METER_CELLS - full);
  return `${bar} ${Math.round(context * 100)}% context`;
}

/**
 * What can run unasked, which is always shown, and what else is used, as far
 * as there is room.
 */
function factsLine(
  { status, work }: ScreenState,
  room: number,
  canChange: boolean,
): string {
  const { mode, agent, model, context, tokens, cost, settings } = status!;
  // While it works, the line about that says what has been used.
  const isWorking = work !== undefined;
  const name = `● ${MODES[mode].label.toLowerCase()}`;
  // In the order they are shown in, each with how much it matters.
  const facts: [text: string, rank: number][] = [
    [style.strong(MODE_COLORS[mode](name)), 0],
    [canChange ? style.dim("shift+tab") : "", 4],
    [style.dim(shortModel(model)), 1],
    ...settings.map((each): [string, number] => [style.dim(each), 3]),
    // Another agent than the usual one can do other things.
    [agent === "general" ? "" : style.dim(`${agent} agent`), 2],
    [
      tokens > 0 && !isWorking ? style.dim(`${shortCount(tokens)} tokens`) : "",
      7,
    ],
    [cost && !isWorking ? style.dim(cost) : "", 5],
    [
      context > 0
        ? (context >= 0.8 ? style.warning : style.dim)(
            `${Math.round(context * 100)}% context`,
          )
        : "",
      context >= 0.8 ? 0 : 2,
    ],
  ];
  const separator = style.dim(" · ");
  const shown = new Set<number>();
  let used = 0;
  for (const [at, [text, rank]] of facts
    .entries()
    .toArray()
    .sort(([, [, first]], [, [, second]]) => first - second)) {
    const wide = Bun.stringWidth(text) + (used > 0 ? 3 : 0);
    if (!text || (rank > 0 && used + wide > room)) continue;
    shown.add(at);
    used += wide;
  }
  return facts
    .flatMap(([text], at) => (shown.has(at) ? [text] : []))
    .join(separator);
}

/**
 * Everything below the finished output. Always lower than the terminal: a
 * higher one could not be redrawn without clearing what is above it.
 */
export function renderScreen(
  state: ScreenState,
  { columns, rows }: Size,
  /** In seconds, for everything that moves. */
  time: number,
): string {
  const width = usableWidth(columns);
  const limit = Math.max(rows - 1, 3);
  const frame = SPINNER[Math.floor(time / SPINNER_SECONDS) % SPINNER.length];
  const { prompt, question, work, openText, queued, status, octopus } = state;
  /** Tricks are shown at full size, unless something else is going on. */
  const isTrick = TRICKS.some((trick) => trick === octopus?.mood);
  // Not quite at the edge: a window that gets narrower folds what no longer
  // fits, and that is a moment before we hear of it.
  const pictureEnd =
    width - Math.min(width - MIN_WIDTH_FOR_OCTOPUS, EDGE_COLUMNS);
  const isFree = !work && !question;
  const hasStage = besideWidth(pictureEnd, STAGE) >= MIN_WIDTH_BESIDE_STAGE;
  // All but the large one have the same height, and it stays in its place.
  const size =
    isTrick && isFree
      ? LARGE
      : // The confetti takes the width, and a part that was asked about needs it.
        octopus?.mood === "cheering" &&
          isFree &&
          queued.length === 0 &&
          state.outline?.pointed === undefined
        ? { ...SMALL, columns: Math.min(pictureEnd, MAX_CONFETTI_COLUMNS) }
        : hasStage
          ? STAGE
          : SMALL;
  // Always in the same place, so that nothing jumps when work begins or ends.
  const picture =
    octopus &&
    status &&
    (work || (!question && !state.isNew)) &&
    hasRoomFor(isTrick ? size : SMALL, width) &&
    rows >= MIN_ROWS_FOR_OCTOPUS
      ? state.isResizing
        ? Array<string>(size.rows).fill("")
        : state.graphics
          ? blank(size)
          : drawOctopus(octopus, time, size)
      : [];
  /** With the blank row that keeps it off the input. */
  const pictureRows = picture.length > 0 ? picture.length + 1 : 0;
  const textWidth = picture.length > 0 ? besideWidth(pictureEnd, size) : width;

  const bottom: string[] = [];
  if (question) {
    // What is asked about is right above, and has to stay visible.
    const height =
      limit - ROWS_ABOVE_QUESTION - pictureRows - (state.outline ? 1 : 0);
    bottom.push(...questionLines(question, width, height));
    if (bottom.length + 1 < limit) bottom.push("");
    if (status && bottom.length < limit)
      bottom.push(truncate(`  ${factsLine(state, width - 2, false)}`, width));
  } else if (status) {
    bottom.push(
      ...promptLines(
        prompt,
        columns,
        Math.max(Math.floor(rows / 3), 1),
        octopus && picture.length === 0 && !state.isNew
          ? octopusFace(octopus, time)
          : "",
        factsLine(state, width - 8, true),
      ),
    );
    const room = Math.max(limit - bottom.length - pictureRows - 1, 1);
    if (prompt.menu.length > 0)
      bottom.push(...menuLines(prompt, width, Math.min(room, MAX_MENU_ROWS)));
    else if (prompt.showsShortcuts)
      bottom.push(...keyLines(SHORTCUTS, width).slice(0, room));
    else if (state.hint)
      bottom.push(truncate(`  ${style.warning(state.hint)}`, width));
  } else bottom.push(...header(undefined, "", width, octopus, time));

  /** What is going on, next to the octopus. */
  const now: string[] = [];
  let room = limit - bottom.length - 1;
  const { outline } = state;
  const isOutlined = outline?.isLive || outline?.pointed !== undefined;
  /** The parts, or one line of them while something is asked. */
  const outlined = (free: number): string[] =>
    outline && isOutlined
      ? outlineLines(outline.parts, textWidth, free, time, outline.pointed)
      : [];
  if (work && (!question || picture.length > 0)) {
    now.push(workLine(work, frame, time, textWidth));
    if (!question && !work.stopping)
      for (const text of state.thought ?? [])
        now.push(truncate(style.dim(`  ┊ ${text}`), textWidth));
    const free = room - MIN_ROWS_FOR_REST + MIN_ROWS_BELOW;
    // The parts say more than the tasks do.
    const parts = question || free <= 0 ? [] : outlined(free);
    if (parts.length > 0) now.push("", ...parts);
    else if (!question && state.tasks.length > 0 && free > 0)
      now.push(
        ...taskLines(state.tasks, textWidth, Math.min(free, MAX_TASKS_SHOWN)),
      );
  }
  if (question) now.push(...outlined(1));
  else if (!work && status) now.push(...outlined(room - MIN_ROWS_BELOW));
  if (!question && status) {
    for (const text of queued.slice(0, MAX_QUEUED_SHOWN))
      now.push(
        truncate(style.dim(`  Next: ${text.replace(/\s+/g, " ")}`), textWidth),
      );
    if (queued.length > MAX_QUEUED_SHOWN)
      now.push(style.dim(`  … and ${queued.length - MAX_QUEUED_SHOWN} more`));
    if (work && queued.length > 0 && !work.stopping && room - now.length > 4)
      now.push(style.dim(truncate(`  ${QUEUE_KEYS}`, textWidth)));
    if (work) {
      const activities = activityLines(
        state.explored,
        state.activities,
        frame,
        textWidth,
        room - now.length - 2,
      );
      if (activities.length > 0) now.unshift(...activities, "");
    }
  }
  /** Rows of the frame from the top of the octopus to its end. */
  const pictureUp = picture.length + bottom.length + 1;
  const hasPicture = picture.length > 0 && !state.isResizing;
  const middle = picture.length > 0 ? beside(now, picture, pictureEnd) : now;
  if (middle.length > 0) bottom.unshift(...middle, "");

  const above: string[] = [];
  let isRealHeader = false;
  room = limit - bottom.length - 1;
  if (state.isNew && status && !question && !work) {
    // With rows to spare, a window that gets narrower does not push a part of
    // the picture out of sight, where it could not be erased.
    const isLow = room < SMALL.rows + ROWS_TO_SPARE;
    const { folder } = state;
    const isReal =
      state.graphics && octopus && !isLow && hasRoomFor(SMALL, width);
    const lines = header(
      status,
      folder,
      width,
      octopus,
      time,
      isLow,
      Boolean(isReal),
    );
    // Hidden while something else needs the room, such as the menu.
    if (lines.length < room) {
      above.push(...lines, "");
      isRealHeader = Boolean(isReal);
    }
    if (lines.length + 2 < room)
      above.push(truncate(`  ${FIRST_STEPS}`, width), "");
  }
  if (!question && openText) {
    const text = renderOpen(openText, width - 2, room - 1);
    if (text)
      above.push(
        ...hang(state.startsReply ? "● " : "  ", text).split("\n"),
        "",
      );
  }
  // A blank line keeps it apart from the finished output.
  const all = above.length > 0 ? ["", ...above, ...bottom] : ["", ...bottom];
  const place = (at: Omit<Placement, "pixels">, from: typeof SMALL): void => {
    // One that begins above the frame would cover finished output.
    if (at.up <= Math.min(all.length, limit))
      state.graphics!({
        ...at,
        pixels: octopusPixels(octopus!, time, from),
      });
  };
  if (state.graphics && hasPicture)
    place(
      {
        column: pictureEnd - size.columns,
        up: pictureUp,
        columns: size.columns,
        rows: size.rows,
      },
      size,
    );
  // The one in the header, which is the first thing in the frame.
  else if (state.graphics && isRealHeader)
    place({ column: 0, up: all.length - 1, ...SMALL }, SMALL);
  // Terminals do not count spaces at the end when they fold a line.
  return all.slice(-limit).join("\n").replace(/ +$/gm, "");
}
