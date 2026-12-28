import { request as httpsRequest, type RequestOptions } from "node:https";
import { isIP } from "node:net";
import { z } from "zod";
import { MAX_TOOL_OUTPUT_CHARS, limitOutput } from "./output";
import {
  assertPublicHttps,
  publicAddresses,
  unlessAborted,
} from "./public-address";
import { defineTool } from "./tool";

/** Long enough for all agents that work on one thing, and too short for news. */
const REUSE_MS = 15 * 60_000;
const MAX_REDIRECTS = 3;
const MAX_SHOWN_URL_CHARS = 2_000;
const MAX_BYTES = MAX_TOOL_OUTPUT_CHARS * 4;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

type FetchedPage = {
  status: number;
  location?: string;
  body: string;
  truncated: boolean;
};

/** The part after # stays in the browser. */
function sentUrl(url: string): string {
  const sent = new URL(url);
  sent.hash = "";
  return sent.href;
}

async function requestPublicUrl(
  url: URL,
  signal: AbortSignal,
): Promise<FetchedPage> {
  assertPublicHttps(url);
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const [resolved] = await publicAddresses(hostname, signal);

  const page = Promise.withResolvers<FetchedPage>();
  const options: RequestOptions = {
    hostname,
    port: 443,
    path: `${url.pathname}${url.search}`,
    method: "GET",
    headers: { accept: "text/plain,text/html,application/json,*/*" },
    servername: isIP(hostname) ? undefined : hostname,
    // Pin the address that was checked. Callers that ask for all addresses
    // (Bun does) expect a list rather than a single address.
    lookup: ((_hostname, options, callback) => {
      if (options.all) callback(null, [resolved]);
      else callback(null, resolved.address, resolved.family);
    }) as NonNullable<RequestOptions["lookup"]>,
  };
  const request = httpsRequest(options, (response) => {
    const chunks: Buffer[] = [];
    let bytesRead = 0;
    const finish = (truncated: boolean): void =>
      page.resolve({
        status: response.statusCode ?? 0,
        location: response.headers.location,
        body: Buffer.concat(chunks).toString("utf8"),
        truncated,
      });
    response.on("data", (chunk: Buffer | string) => {
      if (bytesRead >= MAX_BYTES) return;
      const data = Buffer.from(chunk);
      chunks.push(data.subarray(0, MAX_BYTES - bytesRead));
      bytesRead += data.length;
      if (bytesRead > MAX_BYTES) {
        finish(true);
        request.destroy();
      }
    });
    response.on("end", () => finish(false));
    response.on("error", page.reject);
  });
  request.on("error", page.reject);
  request.end();
  try {
    return await unlessAborted(page.promise, signal);
  } finally {
    // Closes the connection when it is still open. Nothing more is needed from it.
    request.destroy();
  }
}

const withoutWww = ({ hostname }: URL): string =>
  hostname.replace(/^www\./, "");

/**
 * Where a redirect leads. Another site needs a call of its own: the user approved
 * only this one, and many sites redirect to any address that a link names.
 */
export function redirectTarget(from: URL, location: string): URL {
  const target = new URL(location, from);
  if (withoutWww(target) !== withoutWww(from))
    throw new Error(
      `The page leads to another site, which was not approved: ${target.href.slice(0, MAX_SHOWN_URL_CHARS)} To load it, call fetch_url with that address.`,
    );
  return target;
}

async function fetchPage(url: URL, signal: AbortSignal): Promise<FetchedPage> {
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const page = await requestPublicUrl(url, signal);
    if (!REDIRECT_STATUSES.has(page.status) || !page.location) return page;
    url = redirectTarget(url, page.location);
  }
  throw new Error("Fetch exceeded the redirect limit.");
}

export const fetchUrl = defineTool({
  name: "fetch_url",
  readOnly: true,
  volatile: true,
  description:
    "Fetch a public HTTPS URL; internal and private network addresses are blocked. A redirect to another site is not followed, but you get its address. Requires user approval.",
  input: z.object({
    url: z
      .string("must be a valid URL.")
      .refine(URL.canParse, "must be a valid URL.")
      .describe("Public HTTPS URL."),
  }),
  approvalReason: () =>
    "Sends this URL to an outside server. Check that it contains no private data.",
  reuse: ({ url }) => ({
    intent: sentUrl(url),
    scope: "everywhere",
    dependsOn: "time",
    maxAgeMs: REUSE_MS,
  }),
  run: async ({ url }, { timeoutMs, signal, maxOutputChars }) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const { status, body, truncated } = await fetchPage(
        new URL(url),
        signal ? AbortSignal.any([signal, timeout]) : timeout,
      );
      if (status < 200 || status >= 300)
        throw new Error(
          `Fetch failed with HTTP ${status}: ${body.slice(0, 500)}`,
        );
      return limitOutput(body, maxOutputChars, truncated);
    } catch (error) {
      if (signal?.aborted) throw new Error("Fetch cancelled by user.");
      if (timeout.aborted)
        throw new Error(`Fetch timed out after ${timeoutMs} ms.`);
      throw error;
    }
  },
});
