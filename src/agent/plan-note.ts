import type { Message } from "../types";

/** The heading by which the harness knows that a reply is the finished plan. */
const PLAN_HEADING = "# Plan";

/**
 * Notes stand at the end of the user's message. In the system prompt they
 * would make the provider's cache useless with every change of the mode.
 */
const PLAN_NOTE = `<mode>Plan mode is on. Explore as much as you need, but change nothing: no files, and no commands that change something. If something important is unclear, ask. When you know enough, reply with a short plan under the heading "${PLAN_HEADING}": the steps, the files they change, and how to check the result. The user decides then.</mode>`;
const PLAN_OVER_NOTE =
  "<mode>Plan mode is off. You may make changes now.</mode>";
const NOTE = /\n\n<mode>[^<]*<\/mode>$/;

/** What the user wrote, without the note. */
export const withoutPlanNote = (text: string): string => text.replace(NOTE, "");

/** The latest message from the user, not counting tool results. */
const lastUserText = (messages: Message[]): string => {
  const last = messages.findLast(
    ({ role, content }) => role === "user" && typeof content === "string",
  );
  return typeof last?.content === "string" ? last.content : "";
};

/** Tells the agent about plan mode, and once when it is over. */
export function withPlanNote(
  text: string,
  isPlanning: boolean,
  earlier: Message[],
): string {
  if (isPlanning) return `${text}\n\n${PLAN_NOTE}`;
  return lastUserText(earlier).endsWith(PLAN_NOTE)
    ? `${text}\n\n${PLAN_OVER_NOTE}`
    : text;
}

export const isPlan = (reply: string): boolean => /^# Plan\b/m.test(reply);
