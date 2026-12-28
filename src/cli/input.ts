import { createInterface, type Interface } from "node:readline";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import type { ReadStream } from "node:tty";
import { PasteFilter } from "./paste-filter";

// Ask the terminal to mark pasted text, and to stop doing so.
const ENABLE_PASTE_MARKERS = "\u001b[?2004h";
const DISABLE_PASTE_MARKERS = "\u001b[?2004l";

/** Reads the user's messages and approval answers. */
export class UserInput {
  private readonly lines: Interface;
  private readonly filter = new PasteFilter();
  private readonly isTerminal: boolean;
  private readonly queued: string[] = [];
  private waiting:
    | { kind: "message" | "answer"; resolve: (line?: string) => void }
    | undefined;
  private ended = false;

  constructor(
    private readonly input: ReadStream,
    private readonly output: NodeJS.WritableStream & { isTTY?: boolean },
    onInterrupt: () => void,
  ) {
    this.isTerminal = Boolean(input.isTTY && output.isTTY);
    this.lines = createInterface({
      input: this.isTerminal ? this.filteredInput() : input,
      output,
      terminal: this.isTerminal,
    });
    this.lines.on("line", (line) => this.receive(line));
    this.lines.on("SIGINT", onInterrupt);
    this.lines.on("close", () => {
      this.ended = true;
      this.settle(undefined);
    });
    if (this.isTerminal) output.write(ENABLE_PASTE_MARKERS);
  }

  /** The next message, or undefined when the input has ended or on the signal. */
  async message(
    prompt: string,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    if (this.queued.length === 0 && !this.ended)
      return this.wait("message", prompt, signal);
    this.output.write(prompt);
    return this.queued.shift();
  }

  /**
   * The answer to an approval prompt. Only a line that arrives after the prompt
   * is shown counts, so text sent earlier can never approve anything.
   */
  async answer(
    prompt: string,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    if (this.ended) return undefined;
    return this.wait("answer", prompt, signal);
  }

  close(): void {
    if (this.isTerminal && !this.ended)
      this.output.write(DISABLE_PASTE_MARKERS);
    this.lines.close();
    // An open stdin would keep the process running.
    this.input.destroy();
  }

  /** The keyboard input with pastes replaced, still able to switch the terminal's mode. */
  private filteredInput(): NodeJS.ReadableStream {
    const filtered = Object.assign(new PassThrough(), {
      isTTY: true,
      setRawMode: (enabled: boolean) => this.input.setRawMode(enabled),
    });
    const decoder = new StringDecoder("utf8");
    this.input.on("data", (chunk: Buffer) => {
      const text = this.filter.push(decoder.write(chunk));
      if (text) filtered.write(text);
    });
    this.input.on("end", () => filtered.end());
    return filtered;
  }

  /** Waits for a line. The signal ends it without one. */
  private async wait(
    kind: "message" | "answer",
    prompt: string,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    if (signal?.aborted) return undefined;
    const cancel = () => this.settle(undefined);
    signal?.addEventListener("abort", cancel, { once: true });
    const line = new Promise<string | undefined>((resolve) => {
      this.waiting = { kind, resolve };
      // The line editor redraws its prompt, so it must be a single line.
      const promptStart = prompt.lastIndexOf("\n") + 1;
      this.output.write(prompt.slice(0, promptStart));
      this.lines.setPrompt(prompt.slice(promptStart));
      this.lines.prompt(true);
    });
    return line.finally(() => signal?.removeEventListener("abort", cancel));
  }

  private receive(line: string): void {
    if (this.waiting?.kind === "answer") this.settle(line);
    else if (this.waiting) this.settle(this.filter.expand(line));
    else this.queued.push(this.filter.expand(line));
  }

  private settle(line: string | undefined): void {
    const waiting = this.waiting;
    this.waiting = undefined;
    // Otherwise typing during a reply would show the old prompt again.
    this.lines.setPrompt("");
    waiting?.resolve(line);
  }
}
