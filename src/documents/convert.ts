import { isInstalled } from "../installed";
import type { DocumentFormat } from "./format";
import type { Answer, Extras, Job } from "./worker";

const TIMEOUT_MS = 30_000;
/** In the installed program, files are named from the root of the project. */
const WORKER = isInstalled
  ? "./src/documents/worker.ts"
  : new URL("./worker.ts", import.meta.url).href;
export const MAX_DOCUMENT_BYTES = 50_000_000;

/**
 * Runs in a thread of its own, because a damaged or huge document can keep a
 * library busy for minutes. The thread can be ended; the harness goes on.
 */
function convert(job: Job, signal?: AbortSignal): Promise<string | Uint8Array> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER);
    const finish = (settle: () => void): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      worker.terminate();
      settle();
    };
    const fail = (error: unknown): void => finish(() => reject(error));
    const stop = (): void => fail(signal?.reason);
    const timer = setTimeout(
      () =>
        fail(
          new Error(
            `The document could not be converted within ${TIMEOUT_MS / 1000} seconds. It may be damaged or too large.`,
          ),
        ),
      TIMEOUT_MS,
    );
    signal?.addEventListener("abort", stop, { once: true });
    worker.onmessage = ({ data }: MessageEvent<Answer>) =>
      "error" in data
        ? fail(new Error(data.error))
        : finish(() => resolve(data.result));
    worker.onerror = ({ message }) =>
      fail(new Error(`The document could not be converted: ${message}`));
    worker.postMessage(job);
  });
}

/** Reading a page takes the whole text, so the last documents are kept. */
const KEPT_TEXTS = 4;
const texts = new Map<string, string>();

export async function documentText(
  format: DocumentFormat,
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<string> {
  const key = `${format} ${bytes.length} ${Bun.hash(bytes).toString(36)}`;
  const text =
    texts.get(key) ??
    ((await convert({ kind: "read", format, bytes }, signal)) as string);
  // Added again, so that the one that was not used for longest comes first.
  texts.delete(key);
  texts.set(key, text);
  for (const oldest of texts.keys()) {
    if (texts.size <= KEPT_TEXTS) break;
    texts.delete(oldest);
  }
  return text;
}

/** Makes a file from Markdown. Throws if the format cannot hold the content. */
export async function makeDocument(
  format: DocumentFormat,
  content: string,
  signal?: AbortSignal,
  extras: Extras = {},
): Promise<Uint8Array> {
  return (await convert(
    { kind: "write", format, content, ...extras },
    signal,
  )) as Uint8Array;
}
