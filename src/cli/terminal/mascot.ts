import type { ToolUseBlock } from "../../types";
import type { Command } from "../commands";
import type { Word } from "./finale";
import {
  LASTS,
  PASSAGE_SECONDS,
  TRICKS,
  type Mood,
  type Octopus,
  type Trick,
} from "./octopus";
import type { Detail } from "./props";
import { shapesOf } from "./shapes";
import { changesFile } from "./tool-text";

/** Without a key or any work for this long it falls asleep, and drawing stops. */
const AWAKE_SECONDS = 20;
/** A question has to be read, and maybe copied, so it soon keeps still. */
const ASKING_SECONDS = 5;
/** Quick calls would otherwise make it twitch. */
const SHORTEST_MOOD = 0.6;

const WHAT_IT_DOES: Record<Trick, string> = {
  wave: "say hello",
  spin: "turn around, three times",
  dance: "dance, with lights",
  juggle: "juggle three balls",
  jet: "shoot up and float back",
};

type Act = { mood: Mood; seconds: number };

const TOUR = "tour";
/** Everything it does during work, one after the other. */
const TOUR_ACTS: Act[] = [
  { mood: "thinking", seconds: 6.6 },
  { mood: "reading", seconds: 3.2 },
  { mood: "searching", seconds: 2.8 },
  { mood: "editing", seconds: 3 },
  { mood: "running", seconds: 3 },
  { mood: "browsing", seconds: 2.6 },
  { mood: "delegating", seconds: 2.6 },
  { mood: "using", seconds: 2.4 },
  { mood: "writing", seconds: 3.2 },
  { mood: "asking", seconds: 2 },
  { mood: "cheering", seconds: LASTS.cheering! },
];

/** Only in this interface, so it is not among the commands of the harness. */
export const OCTO_COMMAND: Command = {
  name: "/octo",
  argument: "[trick]",
  description: "let the octopus do a trick",
  choices: () => [
    { value: TOUR, description: "show everything it does while it works" },
    ...TRICKS.map((value) => ({ value, description: WHAT_IT_DOES[value] })),
  ],
};

/** The trick a message asks for: any if it names none, undefined if it is no such command. */
export function trickIn(text: string): Trick | typeof TOUR | undefined {
  const [command, name] = text.trim().toLowerCase().split(/\s+/);
  if (command !== OCTO_COMMAND.name) return undefined;
  if (name === TOUR) return TOUR;
  return (
    TRICKS.find((trick) => trick === name) ??
    TRICKS[Math.floor(Math.random() * TRICKS.length)]
  );
}

const WORK: Record<string, Mood> = {
  read_file: "reading",
  search_files: "searching",
  code_map: "searching",
  edit_file: "editing",
  write_file: "editing",
  create_document: "editing",
  create_media: "editing",
  run_command: "running",
  fetch_url: "browsing",
  use_browser: "browsing",
};

/** What it does during a call. Tools of plugins and servers look the same. */
export const moodFor = ({ name }: Pick<ToolUseBlock, "name">): Mood =>
  Object.hasOwn(WORK, name) ? WORK[name] : "using";

const TEST_COMMAND =
  /(^|[;&]\s*)(\w+=\S+ +)*((bun|npm|pnpm|yarn|deno|cargo|go|make|mvn|gradle|swift|dotnet|rake|mix)( run)? test|((npx|bunx|uv run|poetry run|python3? -m) )?(pytest|vitest|jest|mocha|rspec|ctest|phpunit))\b/;
const SHIP_COMMAND = /\b(git push|(npm|bun|pnpm|yarn|cargo) publish)\b/;

/**
 * What the confetti may say after a call, from what it could say before. It
 * must be true: a change after the tests means that they have to pass again.
 */
export function wordAfter(
  call: Pick<ToolUseBlock, "name" | "input">,
  wentWell: boolean,
  result: string,
  word: Word,
): Word {
  if (changesFile(call)) return "DONE";
  if (call.name !== "run_command") return word;
  const { command } = (call.input ?? {}) as { command?: unknown };
  if (typeof command !== "string") return word;
  if (TEST_COMMAND.test(command)) {
    // After a pipe the exit code is not that of the tests.
    const hasBad = shapesOf(call, { result })?.some(
      ({ tone }) => tone === "bad",
    );
    return wentWell && !hasBad ? "PASSED" : "DONE";
  }
  const isShipped =
    SHIP_COMMAND.test(command) && !command.includes("--dry-run");
  return isShipped && wentWell ? "SHIPPED" : word;
}

/** Decides what the octopus does, from what happens in the harness. */
export class Mascot {
  private mood: Mood = "starting";
  private since: number;
  private before: Octopus["before"];
  private detail: Detail | undefined;
  private lastUsed: number;
  /** Done one after the other, before it goes back to what fits the moment. */
  private acts: Act[] = [{ mood: "starting", seconds: LASTS.starting! }];

  /** The clock tells the time in seconds. */
  constructor(private readonly clock: () => number) {
    this.since = this.lastUsed = clock();
  }

  /** The user did something, so it stays awake. */
  noticed(): void {
    this.lastUsed = this.clock();
  }

  /** Does something once, now or after what it is doing. */
  perform(mood: Mood, waits = false): void {
    this.noticed();
    const act = { mood, seconds: LASTS[mood]! };
    if (waits) this.acts.push(act);
    else {
      this.acts = [act];
      this.enter(mood);
    }
  }

  /** Shows all there is to see. */
  tour(): void {
    this.noticed();
    this.acts = [...TOUR_ACTS];
    this.enter(this.acts[0].mood);
  }

  workStarted(): void {
    this.acts = [];
    this.noticed();
  }

  /**
   * `fitting` is what it should do now; without it, it waits or sleeps.
   * `detail` is what that is about.
   */
  now(fitting?: Mood, detail?: Detail): Octopus {
    const time = this.clock();
    while (
      this.acts.length > 0 &&
      this.mood === this.acts[0].mood &&
      time - this.since >= this.acts[0].seconds
    ) {
      this.acts.shift();
      this.lastUsed = time;
    }
    const isUrgent = fitting === "asking" || fitting === "stopping";
    if (isUrgent) this.acts = [];
    const next =
      this.acts[0]?.mood ?? fitting ?? (this.isAwake(time) ? "idle" : "asleep");
    const isTooSoon =
      this.acts.length === 0 &&
      fitting !== undefined &&
      !isUrgent &&
      time - this.since < SHORTEST_MOOD;
    /** Not the made-up ones of a tour, nor those of the mood before. */
    const about =
      this.acts.length === 0 && next === fitting ? detail : undefined;
    const isOther = next !== this.mood || about?.id !== this.detail?.id;
    if (isOther && !isTooSoon) this.enter(next);
    if (!isOther || !isTooSoon) this.detail = about;
    return {
      mood: this.mood,
      age: time - this.since,
      detail: this.detail,
      before: this.before,
    };
  }

  /** Whether it has to be drawn again and again. */
  isMoving(isAsking: boolean): boolean {
    const time = this.clock();
    if (isAsking)
      return this.mood !== "asking" || time - this.since < ASKING_SECONDS;
    return (
      this.acts.length > 0 ||
      this.isAwake(time) ||
      // Not before it has been drawn asleep, with its arms at rest.
      this.mood !== "asleep" ||
      time - this.since < PASSAGE_SECONDS
    );
  }

  /** Whether nothing moves fast, so that fewer frames are enough. */
  get isCalm(): boolean {
    return (
      (this.mood === "idle" || this.mood === "asleep") &&
      this.clock() - this.since > PASSAGE_SECONDS
    );
  }

  private isAwake(time: number): boolean {
    return time - this.lastUsed < AWAKE_SECONDS;
  }

  private enter(mood: Mood): void {
    const time = this.clock();
    const { mood: last, detail } = this;
    this.before = { mood: last, age: time - this.since, detail };
    this.detail = undefined;
    this.mood = mood;
    this.since = time;
  }
}
