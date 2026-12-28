import { oneLine } from "../one-line";
import { isLocal, type Gate } from "./gate";

/** More than these are mostly the same mistake again. */
const MAX_SHOWN = 10;
const MAX_KEPT = 100;
const MAX_CHARS = 300;
const MAX_URL_CHARS = 150;

type Value = {
  value?: unknown;
  description?: string;
  preview?: { properties?: { name: string; value?: string }[] };
};
type Frames = { callFrames: { url: string }[] };
type Thrown = {
  exceptionDetails: {
    text: string;
    url?: string;
    lineNumber: number;
    exception?: Value;
    stackTrace?: Frames;
  };
};
type Sent = { requestId: string; request: { method: string; url: string } };
type Answered = {
  requestId: string;
  response: { status: number; url: string };
};
type Failed = { requestId: string; errorText: string; canceled?: boolean };

/** The message of an error without its stack, or any other value. */
function textOf({ value, description, preview }: Value): string {
  if (description === "Object" && preview?.properties)
    return `{${preview.properties.map((part) => `${part.name}: ${part.value}`).join(", ")}}`;
  return description?.split("\n    at ")[0] ?? String(value);
}

const place = (url: string | undefined, line: number): string => {
  const address = url ? URL.parse(url) : null;
  return address ? `(${address.pathname}:${line + 1})` : "";
};

/** The types of Bun do not know what is in these events. */
const listen = <T>(
  view: Bun.WebView,
  name: `${string}.${string}`,
  hear: (data: T) => void,
): void =>
  view.addEventListener(name, (event) =>
    hear((event as unknown as { data: T }).data),
  );

/** What goes wrong on a page without showing in its text: errors and requests. */
export class Problems {
  private readonly found = new Map<string, { host?: string; times: number }>();
  private readonly requests = new Map<string, Sent["request"]>();

  constructor(private readonly gate: Gate) {}

  async watch(view: Bun.WebView): Promise<void> {
    listen<Thrown>(view, "Runtime.exceptionThrown", (data) => {
      const details = data.exceptionDetails;
      const url = details.url ?? details.stackTrace?.callFrames[0]?.url;
      const text = details.exception ? textOf(details.exception) : details.text;
      this.add(url, `Error: ${text}`, place(url, details.lineNumber));
    });
    listen<Sent>(view, "Network.requestWillBeSent", (data) => {
      this.requests.set(data.requestId, data.request);
    });
    listen<Answered>(view, "Network.responseReceived", (data) => {
      const { status, url } = data.response;
      const method = this.requests.get(data.requestId)?.method ?? "GET";
      this.requests.delete(data.requestId);
      if (status >= 400) this.addRequest({ method, url }, status);
    });
    listen<Failed>(view, "Network.loadingFailed", (data) => {
      const request = this.requests.get(data.requestId);
      this.requests.delete(data.requestId);
      // Pages stop their own requests all the time, such as when one leaves.
      if (!request || data.canceled || data.errorText === "net::ERR_ABORTED")
        return;
      this.addRequest(request, data.errorText);
    });
    await view.cdp("Runtime.enable");
    await view.cdp("Network.enable");
  }

  /** What a page writes to its console. Bun does not say which script did. */
  hear(type: string, args: unknown[]): void {
    if (type !== "error" && type !== "assert") return;
    const texts = args.map((value) =>
      textOf(
        typeof value === "object" && value !== null
          ? (value as Value)
          : { value },
      ),
    );
    this.add(undefined, `console.${type}: ${texts.join(" ")}`);
  }

  clear(): void {
    this.found.clear();
  }

  /**
   * What is new since the last time. Of a public site only its own problems:
   * those of its advertisements would hide them.
   */
  take(site: string | undefined): string[] {
    const isOnThisComputer = site !== undefined && site === this.gate.local;
    const texts = [...this.found]
      .filter(([, { host }]) => isOnThisComputer || (host && host === site))
      .map(([text, { times }]) =>
        times > 1 ? `${text} (${times} times)` : text,
      );
    this.clear();
    const more = texts.length - MAX_SHOWN;
    return more > 0
      ? [...texts.slice(0, MAX_SHOWN), `and ${more} more`]
      : texts;
  }

  private addRequest(
    { method, url: address }: Sent["request"],
    problem: number | string,
  ): void {
    const url = URL.parse(address);
    // Browsers ask for this icon on their own.
    if (!url || !/^https?:$/.test(url.protocol)) return;
    if (url.pathname === "/favicon.ico") return;
    const isStopped =
      problem === 403 && isLocal(url) && url.host !== this.gate.local;
    this.add(
      address,
      `${method} ${oneLine(address, MAX_URL_CHARS)} ${
        isStopped
          ? "was stopped by the harness: of the programs on this computer, a page may only reach the one it comes from"
          : typeof problem === "number"
            ? `was answered with ${problem}`
            : `failed: ${problem}`
      }`,
    );
  }

  private add(url: string | undefined, text: string, after = ""): void {
    const line = `${oneLine(text, MAX_CHARS)}${after && ` ${oneLine(after, MAX_URL_CHARS)}`}`;
    const known = this.found.get(line);
    if (known) known.times++;
    else if (this.found.size < MAX_KEPT)
      this.found.set(line, {
        host: (url && URL.parse(url)?.host) || undefined,
        times: 1,
      });
  }
}
