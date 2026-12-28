import { z } from "zod";
import { REVIEWER_AGENT } from "../agents/built-in";
import { DELEGATE } from "../agents/delegate";
import { errorMessage } from "../errors";
import { defineTool, text } from "../tools/tool";
import { withoutHarnessNotes } from "../agent/harness-note";
import type { AgentTurn } from "../agent/turn";
import type { Attachment } from "../types";
import { isSpendingLimit } from "./costs";
import {
  checksFailMessage,
  goalMessage,
  notReachedMessage,
} from "../agent/own-messages";
import { replyTo } from "./reply";
import { runHelper, type Work } from "./work";

/** How the reviewer reports. */
export const GIVE_VERDICT = "give_verdict";
const MAX_ROUNDS = 5;

type Verdict = {
  result: "reached" | "not_reached" | "needs_user";
  findings: string;
};

/** The goal in a `/goal` command, empty if it has none, or undefined for other input. */
export const goalIn = (input: string): string | undefined =>
  /^\/goal(?:\s+(.*))?$/is
    .exec(input)
    ?.slice(1)
    .map((goal) => goal ?? "")[0];

/**
 * Has the reviewer check the goal with fresh eyes: it sees the goal and the
 * result, but not how the agent got there. Undefined if it gives no verdict.
 */
async function review(
  goal: string,
  { text: answer, verdict: checked }: AgentTurn,
  work: Work,
): Promise<Verdict | undefined> {
  let verdict: Verdict | undefined;
  const giveVerdict = defineTool({
    name: GIVE_VERDICT,
    description: "Report the result of your check. Call it once, at the end.",
    input: z.object({
      result: z
        .enum(
          ["reached", "not_reached", "needs_user"],
          "must be reached, not_reached or needs_user.",
        )
        .describe(
          "needs_user: only the user can solve what is missing, for example with a decision or access",
        ),
      findings: text(
        "What you checked and how, and exactly what is still missing or wrong",
      ),
    }),
    run: async (given) => {
      verdict = given;
      return "Recorded. You are done.";
    },
  });
  const reviewer = work.choice.prepare(REVIEWER_AGENT.name);
  const tools = reviewer.tools.tools.filter(
    ({ definition }) => definition.name !== DELEGATE,
  );
  // It has to look for itself, whatever others found out.
  const checksItself: Work = { ...work, knowledge: undefined };
  const checks = checked
    ? `\n\nThe harness ran the project's checks after the last change. The result:\n<checks>\n${withoutHarnessNotes(checked.summary)}\n</checks>`
    : "";
  await runHelper(
    reviewer,
    [...tools, giveVerdict],
    `Check whether this goal has been reached:\n<goal>\n${goal}\n</goal>\n\nThe final message of the agent that worked on it. Its claims may be wrong:\n<message>\n${answer}\n</message>${checks}\n\nEnd with a call to ${GIVE_VERDICT}.`,
    checksItself,
    { title: "Check the goal" },
  );
  return verdict;
}

/**
 * Works on a goal until an independent check finds that it is reached. All
 * rounds share one MAX_TURN_TOKENS and MAX_TURN_COST. Failures are shown, never thrown.
 */
export async function pursueGoal(
  goal: string,
  work: Work,
  attachments?: Attachment[],
): Promise<boolean> {
  const { session, view, spending, signal } = work;
  let message = goalMessage(goal);
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const files = round === 1 ? attachments : undefined;
    const turn = await replyTo(message, work, files);
    // The rounds share the limits, so there is nothing left for a check.
    if (
      !turn ||
      turn.stopReason === "refusal" ||
      isSpendingLimit(turn.stopReason)
    )
      return false;
    // No need to ask anyone: this alone means that the work is not done.
    if (turn.verdict?.status === "failed" && !signal.aborted) {
      view.note(
        `[Goal not reached yet, round ${round} of ${MAX_ROUNDS}: the checks fail.]`,
      );
      message = checksFailMessage(goal);
      continue;
    }

    const spentBefore = spending.total;
    let verdict: Verdict | undefined;
    try {
      verdict = await review(goal, turn, work);
    } catch (error) {
      view.problem(
        signal.aborted
          ? "Stopped."
          : `The goal could not be checked: ${errorMessage(error)}`,
      );
      return false;
    } finally {
      session.addUsageSince(spentBefore, spending.total);
    }

    if (!verdict) {
      view.problem(
        "The reviewer gave no verdict, so the goal is not confirmed.",
      );
      return false;
    }
    if (verdict.result === "reached") {
      view.note(
        `${verdict.findings}\n[Goal reached, confirmed in round ${round}.]`,
      );
      return true;
    }
    if (verdict.result === "needs_user") {
      view.note(
        `${verdict.findings}\n[The goal needs something from you. Reply to continue.]`,
      );
      return false;
    }
    view.note(
      `${verdict.findings}\n[Goal not reached yet, round ${round} of ${MAX_ROUNDS}.]`,
    );
    message = notReachedMessage(goal, verdict.findings);
  }
  view.note("[Stopped. Use /goal again to keep going.]");
  return false;
}
