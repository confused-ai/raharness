/** Like Promise.all over `items.map(worker)`, but runs only so many at a time. */
export async function mapWithLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const work = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index], index);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, work),
  );
  return results;
}

/**
 * Waits for work, but not longer than `timeoutMs` or after the signal. That does
 * not stop the work itself; its result is then ignored. `what` starts the message.
 */
export async function waitAtMost<T>(
  timeoutMs: number,
  what: string,
  work: () => T | Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) throw new Error(`${what} was cancelled.`);
  const { promise: givenUp, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(
    () => reject(new Error(`${what} did not finish within ${timeoutMs} ms.`)),
    timeoutMs,
  );
  const cancel = (): void => reject(new Error(`${what} was cancelled.`));
  // Not `signal` itself: in Bun, a signal of AbortSignal.timeout never fires any
  // more once its last listener has been removed.
  const cancelled = signal && AbortSignal.any([signal]);
  cancelled?.addEventListener("abort", cancel, { once: true });
  try {
    return await Promise.race([givenUp, (async () => work())()]);
  } finally {
    clearTimeout(timer);
    cancelled?.removeEventListener("abort", cancel);
  }
}
