import { isSensitivePath } from "../secrets";

export const MAX_FILE_BYTES = 1_000_000;
/** Files read ahead at the same time. They still come in order. */
const READ_AHEAD = 16;

type FileContent =
  | { kind: "text"; path: string; text: string; bytes: Uint8Array }
  | { kind: "secret" | "large" | "unreadable" };

export async function readContent(path: string): Promise<FileContent> {
  if (isSensitivePath(path)) return { kind: "secret" };
  const file = Bun.file(path);
  if (file.size > MAX_FILE_BYTES) return { kind: "large" };
  const bytes = await file.bytes().catch(() => undefined);
  if (!bytes || bytes.includes(0)) return { kind: "unreadable" };
  return { kind: "text", path, text: new TextDecoder().decode(bytes), bytes };
}

/** Like mapping `read` over the items, with the next few already under way. */
export async function* readAhead<T, R>(
  items: AsyncIterable<T> | Iterable<T>,
  read: (item: T) => Promise<R>,
): AsyncGenerator<R> {
  const queue: Promise<R>[] = [];
  for await (const item of items) {
    queue.push(read(item));
    if (queue.length >= READ_AHEAD) yield queue.shift()!;
  }
  yield* queue;
}
