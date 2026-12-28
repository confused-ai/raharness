import type { Arrivals } from "../schedule/arrivals";
import type { ToolResultBlock, ToolUseBlock } from "../types";
import { UnattendedView } from "./unattended-view";
import type { Controls, EndedReply, UserText } from "./view";

/** After it wakes up, a computer may not be online yet. */
const RETRY_MS = 60_000;

const NOBODY_THERE =
  "Refused: this is a scheduled run, so nobody can approve it. Do not try to get the same in another way. Go on without it, and say in your answer what could not be done.";

/** For a task that the clock started. What matters is kept for later. */
export class ScheduledView extends UnattendedView {
  private sent = 0;
  private hasDoneSomething = false;
  private readonly stopped = new AbortController();

  constructor(
    private readonly task: string,
    private readonly controls: Pick<Controls, "interrupt">,
    private readonly retryMs = RETRY_MS,
    /** Has to know which files the task makes itself. */
    private readonly arrivals?: Arrivals,
  ) {
    super(NOBODY_THERE);
  }

  /** Ends the run, also while it waits to try again. */
  stop(reason: string): void {
    this.fail(reason);
    this.stopped.abort();
    this.controls.interrupt();
  }

  /** The task, and once more if the model could not be reached at all. */
  async message(): Promise<UserText | undefined> {
    const mayTryAgain =
      this.sent === 1 && this.reply === undefined && !this.hasDoneSomething;
    if (this.stopped.signal.aborted || (this.sent > 0 && !mayTryAgain))
      return undefined;
    if (this.sent > 0) {
      await this.pause();
      if (this.stopped.signal.aborted) return undefined;
      // Only what goes wrong now counts.
      this.problems.length = 0;
    }
    this.sent++;
    return { text: this.task, attachments: [] };
  }

  override replyEnded(
    usage: string,
    notice: string | undefined,
    reply: EndedReply,
  ): void {
    super.replyEnded(usage, notice, reply);
    if (this.stopped.signal.aborted) this.isOk = false;
  }

  override toolStarted(call: ToolUseBlock): void {
    this.hasDoneSomething = true;
    this.arrivals?.toolStarted(call);
  }

  override toolEnded(call: ToolUseBlock, _result: ToolResultBlock): void {
    this.arrivals?.toolEnded(call);
  }

  override async close(): Promise<void> {
    this.stopped.abort();
    this.arrivals?.close();
  }

  private pause(): Promise<void> {
    const { signal } = this.stopped;
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, this.retryMs);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}
