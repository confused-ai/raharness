import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import type { Address } from "../tools/public-address";

export const CONNECT_MS = 10_000;

export const withoutBrackets = (hostname: string): string =>
  hostname.replace(/^\[|\]$/g, "");

export function connectTo(host: string, port: number): Promise<Socket> {
  const connected = Promise.withResolvers<Socket>();
  const socket = connect({ host, port });
  const timer = setTimeout(
    () => socket.destroy(new Error(`${host} did not answer.`)),
    CONNECT_MS,
  );
  socket.once("connect", () => connected.resolve(socket));
  socket.once("error", connected.reject);
  return connected.promise.finally(() => clearTimeout(timer));
}

/** Not every network has IPv6, so those addresses come last. */
export async function connectToAny(
  addresses: Address[],
  port = 443,
): Promise<Socket> {
  let problem: unknown;
  for (const { address } of addresses.toSorted((a, b) => a.family - b.family))
    try {
      return await connectTo(address, port);
    } catch (error) {
      problem = error;
    }
  throw problem;
}

/** Passes everything on in both directions, until one side ends. */
export function join(one: Duplex, other: Duplex): void {
  one.pipe(other).pipe(one);
  for (const [stream, peer] of [
    [one, other],
    [other, one],
  ]) {
    stream.on("error", () => peer.destroy());
    stream.on("close", () => peer.destroy());
  }
}
