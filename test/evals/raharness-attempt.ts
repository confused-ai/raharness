/// <reference types="bun" />

/**
 * The whole of Raharness on one task, with a user who says yes to everything, as
 * the other harnesses have it in compare.ts. Prints the answer.
 */
import { harnessNote } from "../../src/agent/harness-note";
import { runCli } from "../../src/cli/app";
import type { Approval, UserText } from "../../src/cli/view";
import { GOAL_MISSED, UnattendedView } from "../../src/cli/unattended-view";

const NOTE = harnessNote(
  "This task was given on the command line. Nobody can answer you, so do not ask anything: make a sensible choice and mention it. Only your last message is printed.",
);

class YesView extends UnattendedView {
  private isSent = false;

  constructor(private readonly task: string) {
    super("");
  }

  async message(): Promise<UserText | undefined> {
    if (this.isSent) return undefined;
    this.isSent = true;
    return { text: this.task, attachments: [] };
  }

  override async approve(): Promise<Approval> {
    return { approved: true, always: false };
  }

  /** The first choice is the one that goes on. */
  override async choose(): Promise<never> {
    return { choice: 0, text: "" } as never;
  }
}

const task = process.argv[2];
if (!task) throw new Error("Use compare.ts to start this.");
const view = new YesView(task);
await runCli({
  createView: () => view,
  note: NOTE,
  allowed: ["files"],
  onGoalMissed: () => view.fail(GOAL_MISSED),
});
if (view.reply) console.log(view.reply);
for (const problem of view.problems) console.error(problem);
process.exit(view.isOk && view.reply ? 0 : 1);
