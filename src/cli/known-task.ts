import { realpath } from "node:fs/promises";
import { buildSystemPrompt } from "../agent/prompt";
import { shortHash } from "../knowledge/basis";
import { taskKey } from "../knowledge/intent";
import type { Question } from "../knowledge/knowledge";
import { sameTaskFinder } from "../knowledge/same-task";
import { readAgain } from "../knowledge/task-record";
import { learnProfile, modelKey, profileOf } from "../model/profile";
import type { Toolbox } from "../tools";
import type { AgentRequest } from "../tools/tool";
import type { ActiveAgent } from "./agent-choice";
import type { Work } from "./work";

/** The task itself says that a known result will not do. */
const ASKS_AGAIN = /\b(?:again|anew|afresh|once more|from scratch|re-?run)\b/i;

/**
 * A task for a helper, as a question that others may have answered. Only the
 * same agent with the same instructions, tools and model gives the same answer.
 */
export async function taskQuestion(
  { task, fullAccess, changes, isFresh }: AgentRequest,
  { agent, config }: ActiveAgent,
  tools: Toolbox,
  { memory, skills, spending, signal }: Work,
): Promise<Question> {
  const workspace = await realpath(process.cwd());
  // Says how long results can be, so that reading again gives the same.
  await learnProfile(config, signal);
  return {
    source: `${agent.name} agent`,
    workspace,
    conditions: shortHash(
      JSON.stringify([
        // Has the notes for this folder, and the date: "today" is in many tasks.
        await buildSystemPrompt(agent.instructions, {
          memory: memory.prompt,
        }),
        memory.all,
        modelKey(config),
        config.modelSettings,
        tools.definitions,
        skills.all.map(({ name, version }) => [name, version]),
        fullAccess,
        changes,
      ]),
    ),
    intent: task,
    key: taskKey(task),
    maxAgeMs: config.reuseMinutes * 60_000,
    isFresh: isFresh || ASKS_AGAIN.test(task),
    findSame: sameTaskFinder({ config, spending, signal }),
    repeat: readAgain(tools, {
      timeoutMs: config.toolTimeoutMs,
      maxOutputChars: profileOf(config).toolOutputChars,
      signal,
    }),
  };
}
