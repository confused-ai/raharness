import { printable } from "../printable";
import type { UserText } from "./view";

const UNITS: Record<string, number> = { m: 60_000, h: 3_600_000 };
/** Longer pauses need something that also runs while the harness does not. */
const MAX_PAUSE_MS = 24 * UNITS.h;
const MAX_TEXT_CHARS = 100;
/** Runs cost money, and nobody may be looking. */
const MAX_RUNS = 100;

const USAGE =
  "For example: /loop 10m check the build and fix what fails. The pause is in minutes or hours, up to 24h. /loop stop ends it.";

type Loop = {
  pause: string;
  pauseMs: number;
  text: string;
  runs: number;
  nextAt: number;
};

/** Sends the same message again and again, with a pause after each reply. */
export class MessageLoop {
  private loop: Loop | undefined;
  private running = false;

  /** `isCommand` finds commands of the harness, which are not for repeating. */
  constructor(private readonly isCommand: (name: string) => boolean) {}

  /** Starts, shows or stops the loop. Undefined for other input. */
  command(input: string): string | undefined {
    const [, argument] = /^\/loop(?:\s+([^]*))?$/i.exec(input.trim()) ?? [];
    if (argument === undefined)
      return /^\/loop$/i.test(input.trim()) ? this.describe() : undefined;
    if (/^stop$/i.test(argument))
      return this.stop() ? "The loop has ended." : "No loop is running.";
    const [, count, unit, text] =
      /^(\d+)([mh])\s+([^]+)$/i.exec(argument) ?? [];
    if (!text) return USAGE;
    const pauseMs = Number(count) * UNITS[unit.toLowerCase()];
    if (pauseMs === 0 || pauseMs > MAX_PAUSE_MS) return USAGE;
    const name = text.split(/\s/, 1)[0].toLowerCase();
    if (name !== "/goal" && this.isCommand(name))
      return `${name} cannot be repeated. A loop sends a message, a skill or a /goal.`;
    const pause = `${count}${unit.toLowerCase()}`;
    const replaced = this.stop() ? "This replaces the earlier loop. " : "";
    this.loop = { pause, pauseMs, text, runs: 0, nextAt: Date.now() };
    return `${replaced}Sends this now, and again ${pause} after each reply, until /loop stop, the end of the harness or ${MAX_RUNS} runs.`;
  }

  /**
   * The next message: from `receive`, or the loop's own when that is due first.
   * `receive` has to give up when its signal says so.
   */
  async next(
    receive: (signal?: AbortSignal) => Promise<UserText | undefined>,
    announce: (note: string) => void,
  ): Promise<UserText | undefined> {
    const { loop } = this;
    this.running = false;
    if (!loop) return receive();
    const due = new AbortController();
    const timer = setTimeout(
      () => due.abort(),
      Math.max(0, loop.nextAt - Date.now()),
    );
    const message = await receive(due.signal).finally(() =>
      clearTimeout(timer),
    );
    if (message || !due.signal.aborted) return message;
    loop.runs++;
    // Also when no turn follows, or it would run again at once.
    loop.nextAt = Date.now() + loop.pauseMs;
    this.running = true;
    announce(`Loop, run ${loop.runs}: ${printable(loop.text, MAX_TEXT_CHARS)}`);
    return { text: loop.text, attachments: [] };
  }

  /**
   * After each message was handled. Says so if that was the last run: who stops
   * a run does not expect it to start again later.
   */
  handled(wasStopped: boolean): string | undefined {
    const { loop } = this;
    if (!loop || !this.running) return undefined;
    this.running = false;
    loop.nextAt = Date.now() + loop.pauseMs;
    if (!wasStopped && loop.runs < MAX_RUNS) return undefined;
    this.stop();
    return wasStopped
      ? "The loop has ended, because you stopped its run."
      : `The loop has ended after ${MAX_RUNS} runs.`;
  }

  private stop(): boolean {
    const wasRunning = this.loop !== undefined;
    this.loop = undefined;
    this.running = false;
    return wasRunning;
  }

  private describe(): string {
    if (!this.loop) return `No loop is running. ${USAGE}`;
    const { pause, text, runs, nextAt } = this.loop;
    const minutes = Math.max(1, Math.round((nextAt - Date.now()) / 60_000));
    return `Every ${pause}, ${runs} ${runs === 1 ? "run" : "runs"} so far, next in about ${minutes} min: ${printable(text, MAX_TEXT_CHARS)}\n/loop stop ends it.`;
  }
}
