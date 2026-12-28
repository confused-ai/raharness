import type { Message } from "../types";
import type { NoProgress } from "./progress";
import type { SpendingLimit } from "./spending";
import { TurnState } from "./turn-state";

/** Why the harness ends a turn that the model did not finish. */
export type EarlyStop = NoProgress | SpendingLimit | "max_steps";

/** Complete the sentence "The work stops here because ...". */
const REASONS: Record<EarlyStop, string> = {
  max_steps: "all steps allowed for one message are used",
  max_turn_tokens: "the tokens allowed for one message are used up",
  max_turn_cost: "the money allowed for one message is used up",
  max_day_cost: "the money allowed for today is used up",
  no_progress: "the last steps repeated themselves without getting any further",
  invalid_calls: "the last tool calls were all invalid",
};

/**
 * Asks for a report in place of the next step. Stands at the end of the last
 * result, only for this request, so that everything before comes from the cache.
 */
export function askForReport(messages: Message[], stop: EarlyStop): Message[] {
  const last = messages.at(-1);
  if (last?.role !== "user" || typeof last.content === "string")
    return messages;
  const request = `[The work stops here because ${REASONS[stop]}. Do not call any more tools: they will not run. Tell the user in a few sentences what is done, what is not, and what the next step would be. Say only what the results above show.]`;
  const content = last.content.map((block, index, { length }) =>
    index === length - 1 && block.type === "tool_result"
      ? { ...block, content: `${block.content}\n\n${request}` }
      : block,
  );
  return [...messages.slice(0, -1), { role: "user", content } as Message];
}

/** What the harness can say itself, for when the model does not. */
export function ownReport(messages: Message[], stop: EarlyStop): string {
  const state = new TurnState();
  for (const message of messages) state.add(message);
  return [
    `The work stopped before it was finished, because ${REASONS[stop]}.`,
    ...state.describe(),
  ].join("\n\n");
}
