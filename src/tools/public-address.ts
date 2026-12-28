import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

const DNS_TIMEOUT_MS = 5_000;

function subnets(family: "ipv4" | "ipv6", ranges: string[]): BlockList {
  const list = new BlockList();
  for (const range of ranges) {
    const [address, prefix] = range.split("/");
    list.addSubnet(address, Number(prefix), family);
  }
  return list;
}

const NON_PUBLIC_IPV4 = subnets("ipv4", [
  "0.0.0.0/8", // this network
  "10.0.0.0/8", // private
  "100.64.0.0/10", // carrier-grade NAT
  "127.0.0.0/8", // this computer
  "169.254.0.0/16", // link-local, with the metadata servers of clouds
  "172.16.0.0/12", // private
  "192.0.0.0/24", // protocol assignments
  "192.0.2.0/24", // documentation
  "192.168.0.0/16", // private
  "198.18.0.0/15", // benchmarks
  "198.51.100.0/24", // documentation
  "203.0.113.0/24", // documentation
  "224.0.0.0/3", // multicast, reserved and broadcast
]);
// IPv6 is the other way around: only one range is handed out for public use.
const PUBLIC_IPV6 = subnets("ipv6", ["2000::/3"]);
const NON_PUBLIC_IPV6 = subnets("ipv6", [
  "2001:db8::/29", // documentation
  // Tunnels, whose addresses contain an IPv4 address that could be a private one.
  "2001::/32", // Teredo
  "2002::/16", // 6to4
]);

export function isPublicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4:
      return !NON_PUBLIC_IPV4.check(address, "ipv4");
    case 6:
      return (
        PUBLIC_IPV6.check(address, "ipv6") &&
        !NON_PUBLIC_IPV6.check(address, "ipv6")
      );
    default:
      return false;
  }
}

/** Stops waiting for a promise when the signal is aborted. */
export async function unlessAborted<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  const aborted = Promise.withResolvers<never>();
  const abort = (): void => aborted.reject(signal.reason);
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([promise, aborted.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export type Address = { address: string; family: number };

async function lookupAll(
  hostname: string,
  signal: AbortSignal,
): Promise<Address[]> {
  const timeout = AbortSignal.timeout(DNS_TIMEOUT_MS);
  try {
    return await unlessAborted(
      lookup(hostname, { all: true, verbatim: true }),
      AbortSignal.any([signal, timeout]),
    );
  } catch (error) {
    if (timeout.aborted) throw new Error("DNS lookup timed out.");
    throw error;
  }
}

/**
 * The addresses of a host. Throws if any of them is not public. Connect to one
 * of these: a second lookup could give another answer.
 */
export async function publicAddresses(
  hostname: string,
  signal: AbortSignal,
): Promise<Address[]> {
  const family = isIP(hostname);
  const addresses = family
    ? [{ address: hostname, family }]
    : await lookupAll(hostname, signal);
  if (
    addresses.length === 0 ||
    !addresses.every(({ address }) => isPublicAddress(address))
  )
    throw new Error("URL resolves to a private or non-public network address.");
  return addresses;
}

/** What an address must look like before anything is looked up. */
export function assertPublicHttps(url: URL): void {
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error("Only public HTTPS URLs are allowed.");
  if (url.port && url.port !== "443")
    throw new Error("Only HTTPS on port 443 is allowed.");
}
