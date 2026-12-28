import type { HarnessConfig } from "../types";
import { providerInfo } from "./providers";

/** A connection that was opened this recently is still open. */
const AGAIN_MS = 20_000;
const GIVE_UP_MS = 10_000;

type Send = (url: string, init: RequestInit) => Promise<unknown>;

/**
 * A new connection takes a moment, which the next request would wait for. This
 * opens it while the user types, with a request that has no key and no content.
 */
export function connectionWarmer(send: Send = fetch) {
  let opened = "";
  let openedAt = -Infinity;
  return (config: HarnessConfig, now = performance.now()): void => {
    const url = config.baseUrl ?? providerInfo(config.provider).defaultUrl;
    // Without TLS there is little to wait for, as with a model on this computer.
    if (!url?.startsWith("https://")) return;
    const { origin } = new URL(url);
    if (origin === opened && now - openedAt < AGAIN_MS) return;
    opened = origin;
    openedAt = now;
    // If this fails, the request itself will say why.
    void send(origin, {
      method: "HEAD",
      redirect: "manual",
      signal: AbortSignal.timeout(GIVE_UP_MS),
    }).catch(() => {});
  };
}
