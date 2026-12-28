import { isPlan } from "../agent/plan-note";
import { PLAN_APPROVED } from "../agent/own-messages";
import type { Attachment } from "../types";
import { replyTo } from "./reply";
import type { Work } from "./work";

/**
 * Answers a message. When that ends with a plan, the user decides whether it
 * is carried out, or says what to change about it.
 */
export async function replyAndPlan(
  text: string,
  work: Work,
  attachments?: Attachment[],
): Promise<void> {
  const { view, permissions, session, signal } = work;
  let message = text;
  let files = attachments;
  while (true) {
    const turn = await replyTo(message, work, files);
    files = undefined;
    if (!turn || permissions.mode !== "plan" || !isPlan(turn.text)) return;
    const answer = await view.choose(
      "Carry out this plan?",
      [
        "Yes, and accept file changes",
        "Yes, and ask before each change",
        "No, keep planning",
      ],
      signal,
    );
    if (!answer || signal.aborted) return;
    if (answer.choice < 2) {
      permissions.mode = answer.choice === 0 ? "edits" : "manual";
      message = PLAN_APPROVED;
    } else if (answer.text) message = answer.text;
    else return;
    session.typed.push(message);
  }
}
