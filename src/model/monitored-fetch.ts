import { AsyncLocalStorage } from "node:async_hooks";

type OnBytes = (count: number) => void;

const current = new AsyncLocalStorage<OnBytes>();

/** Reports the size of everything that responses to requests made by `action` receive. */
export const monitorBytes = <T>(onBytes: OnBytes, action: () => T): T =>
  current.run(onBytes, action);

/**
 * The fetch function for all providers. It sees raw bytes, so it also notices
 * the keep-alive comments that the SDK skips.
 */
export const monitoredFetch = Object.assign(
  async (...args: Parameters<typeof fetch>): Promise<Response> => {
    const response = await fetch(...args);
    const onBytes = current.getStore();
    if (!onBytes || !response.body) return response;
    const body = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          onBytes(chunk.length);
          controller.enqueue(chunk);
        },
      }),
    );
    return new Response(body, response);
  },
  { preconnect: fetch.preconnect },
);
