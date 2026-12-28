import { rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorMessage } from "../errors";
import { unlessAborted } from "../tools/public-address";
import { Gate, isLocal } from "./gate";
import inPage from "./in-page.js" with { type: "text" };
import type { Key } from "./keys";
import { Problems } from "./problems";
import { signIn } from "./sign-in";

const WIDTH = 1280;
const HEIGHT = 900;
/** A page that still loads after this is read as it is. */
const LOAD_MS = 20_000;
/** How long a page may go on changing after a click. */
const SETTLE_MS = 8_000;
const LOOK_AGAIN_MS = 250;
/** An unused browser takes hundreds of megabytes. */
const IDLE_MS = 10 * 60_000;

const FLAGS = [
  // Without this, Chrome goes to programs on this computer directly.
  "--proxy-bypass-list=<-loopback>",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-sync",
  "--mute-audio",
];

export type PageText = {
  title: string;
  url: string;
  text: string;
  /** What the page asked or said in a window of its own. */
  asked: string[];
  /** Errors and failed requests since the last time. */
  problems: string[];
};

/** What a number in the text of a page stands for. */
export type Described = {
  kind: string;
  label: string;
  /** What the icon of an element without a label is called, or "". */
  icon: string;
  /** What it belongs to, if others have the same label, or "". */
  where: string;
  canType: boolean;
  isPrivate: boolean;
  isDisabled: boolean;
};

type Ask =
  | { action: "read" | "mark"; next: number }
  | { action: "describe" | "place"; number: number }
  | { action: "focus"; number: number; text: string }
  | { action: "state" | "scroll" | "back" | "focused" | "unmark" };

type State = { url: string; isReady: boolean; size?: number };

type Tab = { view: Bun.WebView; problems: Problems };

type Open = Tab & { gate: Gate; folder: string; port: number };

/**
 * One tab of a browser without a window. It has a profile of its own, so the
 * user is signed in nowhere, and nothing is left of it afterwards.
 */
export class Browser {
  private opened?: Open;
  /** The address of the page as it was last seen. */
  private url = "";
  /** What the tab is busy with. If that never ends, only a new tab helps. */
  private readonly pending = new Set<Promise<unknown>>();
  /** Numbers are never used twice, so an old one cannot mean something else. */
  private next = 1;
  private previous: Promise<unknown> = Promise.resolve();
  private idle?: ReturnType<typeof setTimeout>;
  private readonly closeOnExit = (): void => this.close();

  constructor(private readonly chrome: string) {}

  /** The site that is open, such as "example.com". */
  get site(): string | undefined {
    return (this.opened && URL.parse(this.url)?.host) || undefined;
  }

  open(address: string, signal: AbortSignal): Promise<void> {
    return this.inTurn(async () => {
      const opened = (this.opened ??= await this.start());
      if (this.pending.size > 0) {
        opened.view.close();
        Object.assign(opened, await this.newTab(opened));
      }
      const { view, gate, problems } = opened;
      problems.clear();
      const url = new URL(address);
      gate.local = isLocal(url) ? url.host : undefined;
      try {
        const loading = this.track(view.navigate(url.href));
        await unlessAborted(
          Promise.race([loading, Bun.sleep(LOAD_MS)]),
          signal,
        );
      } catch (error) {
        if (signal.aborted) throw error;
        // Anything else is not about the page: the browser itself may be gone.
        if (!errorMessage(error).includes("net::")) this.close();
        throw new Error(
          `The page did not open: ${gate.problemWith(url.host) ?? errorMessage(error)}`,
        );
      }
      await this.settle(signal);
    });
  }

  read(signal: AbortSignal): Promise<PageText> {
    return this.inTurn(async () => {
      const { title, text, next, asked } = await this.ask<{
        title: string;
        text: string;
        next: number;
        asked: string[];
      }>({ action: "read", next: this.next }, signal);
      this.next = next;
      const problems = this.current().problems.take(this.site);
      return { title, url: this.url, text, asked, problems };
    });
  }

  describe(number: number, signal?: AbortSignal): Promise<Described> {
    return this.inTurn(() => this.ask({ action: "describe", number }, signal));
  }

  /** What a key would go to, or null if that is nothing in particular. */
  focused(signal?: AbortSignal): Promise<Described | null> {
    return this.inTurn(() => this.ask({ action: "focused" }, signal));
  }

  press(key: Key, signal: AbortSignal): Promise<void> {
    return this.inTurn(async () => {
      const { view } = this.current();
      const { code, modifiers, text } = key;
      const event = {
        key: key.key,
        code,
        modifiers,
        windowsVirtualKeyCode: key.keyCode,
      };
      const pressed = async (): Promise<void> => {
        await view.cdp("Input.dispatchKeyEvent", {
          ...event,
          type: text ? "keyDown" : "rawKeyDown",
          text,
        });
        await view.cdp("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
      };
      await unlessAborted(this.track(pressed()), signal);
      await this.settle(signal);
    });
  }

  /** Puts the mouse on an element, which opens some menus. */
  hover(number: number, signal: AbortSignal): Promise<void> {
    return this.inTurn(async () => {
      const { x, y } = await this.ask<{ x: number; y: number }>(
        { action: "place", number },
        signal,
      );
      const moved = this.current().view.cdp("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x,
        y,
      });
      await unlessAborted(this.track(moved), signal);
      await this.settle(signal);
    });
  }

  click(number: number, signal: AbortSignal): Promise<void> {
    return this.inTurn(async () => {
      const { x, y } = await this.ask<{ x: number; y: number }>(
        { action: "place", number },
        signal,
      );
      await unlessAborted(this.track(this.current().view.click(x, y)), signal);
      await this.settle(signal);
    });
  }

  /** Puts a text in the place of what a field has, or chooses from a list. */
  type(
    number: number,
    text: string,
    enter: boolean,
    signal: AbortSignal,
  ): Promise<void> {
    return this.inTurn(async () => {
      const { view } = this.current();
      const done = await this.ask<"focused" | "chosen">(
        { action: "focus", number, text },
        signal,
      );
      if (done === "focused")
        await unlessAborted(
          this.track(text ? view.type(text) : view.press("Backspace")),
          signal,
        );
      if (enter) await unlessAborted(this.track(view.press("Enter")), signal);
      await this.settle(signal);
    });
  }

  back(signal: AbortSignal): Promise<void> {
    return this.inTurn(async () => {
      await this.ask({ action: "back" }, signal);
      await this.settle(signal);
    });
  }

  /** Many pages add more when they are scrolled to the end. */
  scroll(signal: AbortSignal): Promise<void> {
    return this.inTurn(async () => {
      await this.ask({ action: "scroll" }, signal);
      await this.settle(signal);
    });
  }

  /** What the page looks like, as a JPEG in base64, if wanted with numbers. */
  picture(signal: AbortSignal, hasNumbers = false): Promise<string> {
    return this.inTurn(async () => {
      const { view } = this.current();
      try {
        if (hasNumbers)
          this.next = (
            await this.ask<{ next: number }>(
              { action: "mark", next: this.next },
              signal,
            )
          ).next;
        return await unlessAborted(
          this.track(view.screenshot({ encoding: "base64", format: "jpeg" })),
          signal,
        );
      } finally {
        // Without the page, its numbers are gone as well.
        if (hasNumbers)
          await this.ask({ action: "unmark" }, signal).catch(() => undefined);
      }
    });
  }

  close(): void {
    clearTimeout(this.idle);
    const { opened } = this;
    this.opened = undefined;
    if (!opened) return;
    opened.view.close();
    this.release(opened);
  }

  /** One thing at a time: there is only one page. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    clearTimeout(this.idle);
    const current = this.previous.then(work);
    this.previous = current
      .catch(() => undefined)
      .then(() => {
        clearTimeout(this.idle);
        this.idle = setTimeout(() => this.close(), IDLE_MS);
        this.idle.unref();
      });
    return current;
  }

  private track<T>(work: Promise<T>): Promise<T> {
    this.pending.add(work);
    const done = (): void => void this.pending.delete(work);
    work.then(done, done);
    return work;
  }

  private current(): Open {
    if (!this.opened)
      throw new Error('No page is open. Use action "open" with a url first.');
    return this.opened;
  }

  private async start(): Promise<Open> {
    const gate = new Gate();
    const port = await gate.open();
    const folder = await mkdtemp(join(tmpdir(), "raharness-browser-"));
    process.once("exit", this.closeOnExit);
    try {
      const tab = await this.newTab({ gate, folder, port });
      return { ...tab, gate, folder, port };
    } catch (error) {
      this.release({ gate, folder });
      throw new Error(`The browser did not start: ${errorMessage(error)}`);
    }
  }

  private async newTab({
    gate,
    folder,
    port,
  }: Omit<Open, keyof Tab>): Promise<Tab> {
    const problems = new Problems(gate);
    const view = new Bun.WebView({
      console: (type: string, ...args: unknown[]) => problems.hear(type, args),
      width: WIDTH,
      height: HEIGHT,
      dataStore: { directory: folder },
      backend: {
        type: "chrome",
        // Never the browser that the user has open, with all their accounts.
        url: false,
        path: this.chrome,
        argv: [`--proxy-server=http://127.0.0.1:${port}`, ...FLAGS],
      },
    });
    this.pending.clear();
    await view.navigate("about:blank");
    await view.cdp("Page.enable");
    await signIn(view, gate.password);
    await view.cdp("Page.addScriptToEvaluateOnNewDocument", {
      source: `(() => { ${inPage}; prepare(); })()`,
    });
    await view.cdp("Page.setDownloadBehavior", { behavior: "deny" });
    await problems.watch(view);
    return { view, problems };
  }

  private release({ gate, folder }: Pick<Open, "gate" | "folder">): void {
    process.off("exit", this.closeOnExit);
    Bun.WebView.closeAll();
    gate.close();
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // The system clears its temporary folder as well.
    }
  }

  /** Waits until a page stops changing, as most do after a moment. */
  private async settle(signal: AbortSignal): Promise<void> {
    const until = Date.now() + SETTLE_MS;
    let before: State | undefined;
    while (Date.now() < until) {
      await unlessAborted(Bun.sleep(LOOK_AGAIN_MS), signal);
      // Fails while the next page takes the place of this one.
      const now = await this.ask<State>({ action: "state" }, signal).catch(
        () => undefined,
      );
      if (now) this.url = now.url;
      if (now?.isReady && Bun.deepEquals(now, before)) break;
      before = now;
    }
    signal.throwIfAborted();
    const { gate } = this.current();
    // Other sites must not reach a program on this computer.
    if (this.site !== gate.local) gate.local = undefined;
  }

  private async ask<T>(ask: Ask, signal?: AbortSignal): Promise<T> {
    const { view } = this.current();
    const answer = this.track(
      view.evaluate<T>(
        `(() => { ${inPage}; return inPage(${JSON.stringify(ask)}); })()`,
      ),
    );
    return signal ? unlessAborted(answer, signal) : answer;
  }
}
