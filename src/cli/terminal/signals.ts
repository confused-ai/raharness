/** The user has looked away when no key was pressed for this long. */
const AWAY_MS = 10_000;

/** Tells the user outside of the text: in the window's title, and by a notification. */
export class Signals {
  private lastKey = performance.now();
  private title = "";
  private readonly notifies =
    Bun.env.NOTIFICATIONS?.trim().toLowerCase() !== "off";

  /** The title as it was comes back with `close`, where terminals keep it. */
  constructor(private readonly write: (codes: string) => void) {
    write("\u001b[22;0t");
  }

  keyPressed(): void {
    this.lastKey = performance.now();
  }

  setTitle(title: string): void {
    if (title === this.title) return;
    this.title = title;
    this.write(`\u001b]0;${title}\u0007`);
  }

  /** Some terminals show the text; the others at least ring or mark the tab. */
  notify(text: string): void {
    if (!this.notifies || performance.now() - this.lastKey < AWAY_MS) return;
    this.write(`\u001b]9;${text}\u0007\u0007`);
  }

  close(): void {
    this.write("\u001b]0;\u0007\u001b[23;0t");
  }
}
