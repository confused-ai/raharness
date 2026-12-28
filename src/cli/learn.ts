import { requestAbout } from "../agent/history";
import { errorMessage } from "../errors";
import { logEvent } from "../logger";
import { requestModel } from "../model/client";
import { showHidden } from "../printable";
import {
  draftSkill,
  dropDraft,
  learnText,
  mergeText,
  nothingToLearn,
} from "../skills/learn";
import { readSkillText, type Skill } from "../skills/load";
import { saveOwnSkill } from "../skills/own";
import { responseText, type Message } from "../types";
import { totalTokens } from "../usage";
import { spendingFor } from "./costs";
import type { Session } from "./session";
import { basisOf, besideTurns, type RequestBasis } from "./side-request";
import type { Work } from "./work";

/** Work with fewer calls or failures was too easy to learn from. */
const MIN_CALLS = 12;
const MIN_FAILURES = 2;
const MAX_REPAIRS = 2;

/** What the skill should be about, "" if the user does not say, undefined for other input. */
export function learnRequest(input: string): string | undefined {
  const match = /^\/learn(?:\s+([^]*))?$/i.exec(input);
  return match ? (match[1]?.trim() ?? "") : undefined;
}

/** Whether work was long, had detours and ended well, so that it can teach something. */
export function isWorthLearning(session: Session, from: number): boolean {
  const messages = session.conversation.messages.slice(from);
  let calls = 0;
  let failures = 0;
  for (const { content } of messages) {
    if (typeof content === "string") continue;
    for (const block of content) {
      if (block.type === "tool_use") calls++;
      if (block.type === "tool_result" && block.is_error) failures++;
    }
  }
  const last = messages.at(-1);
  return (
    calls >= MIN_CALLS &&
    failures >= MIN_FAILURES &&
    last?.role === "assistant" &&
    !last.content.some(({ type }) => type === "tool_use") &&
    // Set if a check still fails.
    !session.note
  );
}

/** Whether a skill is written after this work without being asked for. */
export const learnsByItself = (
  { session, skills }: Work,
  from: number,
): boolean =>
  skills.ownFolder !== undefined &&
  !session.hasLearned &&
  Bun.env.LEARN_SKILLS?.trim().toLowerCase() !== "off" &&
  isWorthLearning(session, from);

/** A conversation about the skill, which is not part of the user's. */
class Drafting {
  private readonly messages: Message[];

  constructor(
    text: string,
    private readonly work: Work,
    private readonly basis: RequestBasis,
  ) {
    const { conversation } = basis;
    this.messages = requestAbout(
      conversation,
      conversation.messages.length,
      basis.limits,
      text,
    );
  }

  say(text: string): void {
    this.messages.push({ role: "user", content: text });
  }

  async reply(): Promise<string> {
    const { spending, signal } = this.work;
    const { config, system, tools } = this.basis;
    // A stop sequence could cut the skill off unnoticed.
    const modelSettings = { ...config.modelSettings, stopSequences: undefined };
    const response = await requestModel(
      { ...config, modelSettings },
      {
        system,
        messages: this.messages,
        tools: tools.definitions,
        signal,
        requestId: crypto.randomUUID(),
      },
    );
    spending.add(response.usage);
    if (response.stop_reason !== "end_turn")
      throw new Error(`the model did not finish it (${response.stop_reason})`);
    this.messages.push({ role: "assistant", content: response.content });
    return responseText(response);
  }
}

type Draft = { skill: Skill; replaced?: Skill };

/** The next draft, or why there is none. Asks again if it cannot be used. */
async function nextDraft(
  drafting: Drafting,
  { skills }: Work,
  merged: Set<string>,
): Promise<Draft | string> {
  for (let repairs = 0; ;) {
    const reply = await drafting.reply();
    const nothing = nothingToLearn(reply);
    if (nothing !== undefined) return nothing;
    try {
      let skill = await draftSkill(reply);
      const replaced = skills.own.find(({ name }) => name === skill.name);
      if (!replaced && skills.find(skill.name)) {
        await dropDraft(skill);
        throw new Error(`the name ${skill.name} is taken, use another one`);
      }
      if (!replaced) return { skill };
      await dropDraft(skill);
      if (merged.has(replaced.name)) {
        skill = await draftSkill(reply, replaced);
        return { skill, replaced };
      }
      // It was written without knowing what the user's skill says.
      merged.add(replaced.name);
      drafting.say(mergeText(replaced.name, await readSkillText(replaced)));
    } catch (error) {
      if (repairs++ === MAX_REPAIRS) throw error;
      drafting.say(
        `This cannot be used as a skill: ${errorMessage(error)}. Reply with the whole file again.`,
      );
    }
  }
}

/** Shows a draft. Returns whether to save it, or what to change about it. */
async function askAbout(
  { skill, replaced }: Draft,
  { view, outside, signal }: Work,
): Promise<boolean | string> {
  view.note(showHidden(`Skill ${skill.name}\n\n${await readSkillText(skill)}`));
  const warning = outside.isThere
    ? " Text from outside, such as web pages, is in this conversation: check that the skill asks for nothing you do not want."
    : "";
  const answer = await view.choose(
    `${replaced ? `Replace your skill ${skill.name} with this one? The old one is kept in the archive.` : `Save the skill ${skill.name}?`} The assistant will follow what it says, in all projects.${warning}`,
    [
      replaced ? "Yes, replace it" : "Yes, save it",
      "No, or write what to change",
    ],
    signal,
  );
  return answer?.choice === 0 || answer?.text.trim() || false;
}

/** Writes a skill from the conversation, and saves it if the user agrees. Never throws. */
export async function learn(what: string, work: Work): Promise<void> {
  const { session, view, skills, signal } = work;
  const { ownFolder } = skills;
  if (session.conversation.messages.length === 0 || !ownFolder) {
    view.note(
      ownFolder
        ? "There is nothing to learn from yet. Use /learn after some work."
        : "There is no folder for your own skills.",
    );
    return;
  }
  session.hasLearned = true;
  const said = {
    stopped: "Stopped. No skill was saved.",
    failed: "No skill was saved",
  };
  await besideTurns(work, said, async (basis) => {
    await skills.readOwn();
    view.note("[Writing a skill from this conversation...]");
    const drafting = new Drafting(learnText(what, skills.own), work, basis);
    const merged = new Set<string>();
    while (true) {
      const draft = await nextDraft(drafting, work, merged);
      if (typeof draft === "string") {
        view.note(showHidden(`No skill was written. ${draft}`));
        return;
      }
      const { skill, replaced } = draft;
      try {
        const answer = await askAbout(draft, work);
        signal.throwIfAborted();
        if (answer === false) {
          view.note(`${skill.name} was not saved.`);
          return;
        }
        if (answer === true) {
          await saveOwnSkill(skill, replaced, ownFolder);
          await skills.readOwn();
          logEvent("info", "skill.learned", "harness", { skill: skill.name });
          view.note(
            `Saved ${skill.name}. The assistant uses it when it fits, or start it with /skill ${skill.name}. /skills remove ${skill.name} takes it away.`,
          );
          return;
        }
        drafting.say(
          `The user wants this changed:\n${answer}\n\nReply with the whole file again.`,
        );
      } finally {
        await dropDraft(skill);
      }
    }
  });
}

/**
 * After work that can teach something, writes a skill about it in the background
 * and saves it, once in a conversation. The user is told, and can take it back.
 * Text from outside could have planted what the skill says, so then nothing is
 * saved unseen. `LEARN_SKILLS=off` turns it off. Never throws.
 */
export async function learnByItself(from: number, work: Work): Promise<void> {
  const { session, view, skills, outside, signal } = work;
  const { ownFolder } = skills;
  if (!ownFolder || !learnsByItself(work, from)) return;
  session.hasLearned = true;
  if (outside.isThere) {
    view.note(
      "[This work could become a skill. It includes text from outside, such as web pages, so nothing is saved unseen: /learn shows it to you first.]",
    );
    return;
  }
  // The next message has its own limit, and this one's is over.
  const spending = spendingFor(work.choice.active.config, work.costs);
  const own = { ...work, spending };
  try {
    const basis = await basisOf(own);
    await skills.readOwn();
    const drafting = new Drafting(learnText("", skills.own), own, basis);
    const draft = await nextDraft(drafting, own, new Set());
    if (typeof draft === "string") {
      logEvent("info", "skill.not_learned", "harness", { reason: draft });
      return;
    }
    const { skill, replaced } = draft;
    const { name } = skill;
    try {
      signal.throwIfAborted();
      if (replaced?.version === skill.version) return;
      // A skill that the user has chosen stays theirs, also when it is improved.
      const isOurs = !replaced || skills.records?.isLearned(replaced);
      await saveOwnSkill(skill, replaced, ownFolder);
      if (isOurs) skills.records?.learned(skill);
    } finally {
      await dropDraft(skill);
    }
    await skills.readOwn();
    logEvent("info", "skill.learned", "harness", { skill: name });
    const cost = totalTokens(spending.total).toLocaleString("en-US");
    view.note(
      replaced
        ? `[Improved the skill ${name} with what this work showed (${cost} tokens). See it with /skills ${name}; /skills restore ${name} brings the old one back.]`
        : `[Learned the skill ${name} from this work (${cost} tokens). See it with /skills ${name}; /skills remove ${name} takes it away.]`,
    );
  } catch (error) {
    // The user did not ask for it, so it is no problem of theirs.
    logEvent("warn", "skill.learning_failed", "harness", {
      error: errorMessage(error),
    });
  }
}
