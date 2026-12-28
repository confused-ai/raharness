import {
  historyLimits,
  promptChars,
  type HistoryLimits,
} from "../agent/budget";
import { buildSystemPrompt } from "../agent/prompt";
import { errorMessage } from "../errors";
import { learnProfile, profileOf } from "../model/profile";
import type { Toolbox } from "../tools";
import type { Conversation, HarnessConfig } from "../types";
import type { Work } from "./work";

export type RequestBasis = {
  /** As it was when this began: it may go on in the meantime. */
  conversation: Conversation;
  config: HarnessConfig;
  system: string;
  tools: Toolbox;
  limits: HistoryLimits;
};

/** What a request about the conversation starts with: the same as its turns, for the cache. */
export async function basisOf(work: Work): Promise<RequestBasis> {
  const { choice, session, memory, signal } = work;
  const { conversation } = session;
  const { agent, config } = choice.active;
  const tools = session.tools.view(choice.active.tools, config);
  await learnProfile(config, signal);
  const system =
    conversation.system ??
    (await buildSystemPrompt(agent.instructions, {
      memory: memory.prompt,
      contextTokens: profileOf(config).contextTokens,
    }));
  const limits = historyLimits(config, promptChars(system, tools.definitions));
  return { conversation, config, system, tools, limits };
}

/**
 * Does something with the conversation that is not a turn of it. What it uses
 * is counted. Failures are shown after `failed`, never thrown.
 */
export async function besideTurns(
  work: Work,
  said: { stopped: string; failed: string },
  action: (basis: RequestBasis) => Promise<void>,
): Promise<void> {
  const { session, view, spending, signal } = work;
  const spentBefore = spending.total;
  try {
    await action(await basisOf(work));
  } catch (error) {
    view.problem(
      signal.aborted ? said.stopped : `${said.failed}: ${errorMessage(error)}`,
    );
  } finally {
    if (spending.total !== spentBefore)
      session.addUsageSince(spentBefore, spending.total);
  }
}
