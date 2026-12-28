/**
 * Messages that the harness sends in the user's place, to go on with their
 * work. They are in the conversation like others, but the user did not write
 * them, so they are no new request.
 */

const UNTIL_REACHED =
  "\n\nWork until this is fully reached, and check the result yourself before you finish. Someone else will check it after you.";
const CHECKS_FAIL =
  "The goal is not reached yet: the checks of the project still fail.";
const NOT_REACHED =
  "An independent check found that the goal is not reached yet.";

export const PLAN_APPROVED = "The plan is approved. Carry it out.";

export const goalMessage = (goal: string): string => `${goal}${UNTIL_REACHED}`;

export const checksFailMessage = (goal: string): string =>
  `${CHECKS_FAIL} Solve that first. The goal is still:\n${goal}`;

export const notReachedMessage = (goal: string, findings: string): string =>
  `${NOT_REACHED} Its findings:\n${findings}\n\nSolve what is missing. The goal is still:\n${goal}`;

/** Whether a message only goes on with the request before it. */
export const goesOn = (text: string): boolean =>
  text === PLAN_APPROVED ||
  text.startsWith(CHECKS_FAIL) ||
  text.startsWith(NOT_REACHED);

/** What the user wrote of a message that sets a goal. */
export const withoutGoalRules = (text: string): string =>
  text.endsWith(UNTIL_REACHED) ? text.slice(0, -UNTIL_REACHED.length) : text;
