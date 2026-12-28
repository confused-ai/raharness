import { createInterface } from "node:readline";
import { Writable } from "node:stream";

/** The user does not want to go on. */
export class Stopped extends Error {
  constructor() {
    super("Stopped. Nothing was changed.");
  }
}

/** Asks the user, one question after the other. */
export type Questions = {
  say: (text: string) => void;
  /** Throws Stopped on Ctrl-C and Ctrl-D. A hidden answer is not shown while it is typed. */
  ask: (question: string, options?: { hidden?: boolean }) => Promise<string>;
  /** Aborted when the user stops. */
  signal: AbortSignal;
};

/** Asks in the terminal, before the full interface starts. */
export function terminalQuestions(): Questions & Disposable {
  let isHidden = false;
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!isHidden) process.stdout.write(chunk);
      done();
    },
  });
  // Needed to correct an answer that is longer than one line.
  Object.defineProperty(output, "columns", {
    get: () => process.stdout.columns,
  });
  const reader = createInterface({
    input: process.stdin,
    output,
    terminal: true,
    // A key must not come back with the arrow keys.
    historySize: 0,
  });
  const stopped = new AbortController();
  reader.on("SIGINT", () => reader.close());
  reader.on("close", () => stopped.abort(new Stopped()));

  return {
    signal: stopped.signal,
    say: (text) => void process.stdout.write(`${text}\n`),
    ask: (question, { hidden = false } = {}) =>
      new Promise((resolve, reject) => {
        const stop = (): void => {
          isHidden = false;
          process.stdout.write("\n");
          reject(new Stopped());
        };
        if (stopped.signal.aborted) return reject(new Stopped());
        stopped.signal.addEventListener("abort", stop, { once: true });
        if (hidden) process.stdout.write(question);
        isHidden = hidden;
        reader.question(hidden ? "" : question, (answer) => {
          stopped.signal.removeEventListener("abort", stop);
          if (hidden) process.stdout.write("\n");
          isHidden = false;
          resolve(answer.trim());
        });
      }),
    [Symbol.dispose]: () => reader.close(),
  };
}
