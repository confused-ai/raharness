import { contextUse } from "../agent/history";
import { summarize } from "../agent/summarize";
import { besideTurns } from "./side-request";
import type { Work } from "./work";

/** What the summary should keep, "" if the user does not say, undefined for other input. */
export function compactRequest(input: string): string | undefined {
  const match = /^\/compact(?:\s+([^]*))?$/i.exec(input);
  return match ? (match[1]?.trim() ?? "") : undefined;
}

const percent = (share: number): string => `${Math.ceil(share * 100)}%`;

/** Replaces the conversation so far with a summary. Failures are shown, never thrown. */
export async function compact(focus: string, work: Work): Promise<void> {
  const { session, view, plugins, spending, signal } = work;
  const { conversation } = session;
  const { messages, summarizedCount } = conversation;
  if (messages.length === summarizedCount) {
    view.note(
      summarizedCount > 0
        ? "Everything is already summarized."
        : "There is nothing to summarize yet.",
    );
    return;
  }
  const said = {
    stopped: "Stopped. The conversation stays as it is.",
    failed: "The conversation could not be summarized",
  };
  await besideTurns(work, said, async ({ config, ...basis }) => {
    const summarized = await summarize(conversation, messages.length, config, {
      ...basis,
      requestId: crypto.randomUUID(),
      spending,
      focus,
      onNotice: (notice) => view.note(`[${notice}]`),
      signal,
    });
    if (!summarized) return;
    const before = contextUse(conversation, basis.limits);
    const after = contextUse(summarized, basis.limits);
    if (after >= before) {
      view.note(
        "The conversation is so short that a summary would not make it shorter, so it stays as it is.",
      );
      return;
    }
    session.update(summarized);
    plugins.emit("summarized", {
      conversation: session.id,
      messages: messages.length,
      byUser: true,
    });
    view.note(
      `Summarized. The conversation now fills ${percent(after)} of the context, instead of ${percent(before)}.`,
    );
  });
}
