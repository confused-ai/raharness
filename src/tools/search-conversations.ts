import { z } from "zod";
import { hideSecrets } from "../secrets";
import type { SessionMatch } from "../storage/session-store";
import type { Message } from "../types";
import { writtenIn } from "../storage/conversation-search";
import { defineTool, nonEmptyText, positiveInteger, type Tool } from "./tool";

const MAX_CONVERSATIONS = 5;
/** About 2,000 tokens. The rest can be read in another call. */
const MAX_CHARS = 8_000;
const MAX_MESSAGE_CHARS = 2_000;
const SHORT_ID_CHARS = 8;
const WARNING =
  "This was true when it was written: check files and facts before you rely on them.";

/** The saved conversations of this folder. */
export type PastConversations = {
  search(text: string): SessionMatch[];
  /** By the beginning of its id. */
  read(id: string): Message[] | undefined;
};

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

function listOf(matches: SessionMatch[]): string {
  if (matches.length === 0)
    return "No matches. Try other or fewer words, or ask the user.";
  const shown = matches.slice(0, MAX_CONVERSATIONS);
  const more = matches.length - shown.length;
  return [
    ...shown.map(({ id, title, updatedAt, messageCount, passages }) =>
      [
        `${id.slice(0, SHORT_ID_CHARS)}: "${oneLine(title).slice(0, 80)}", ${new Date(updatedAt).toLocaleDateString("sv")}, ${messageCount} messages`,
        ...passages.map(
          ({ position, role, text }) =>
            `- message ${position + 1}, ${role}: ${oneLine(text)}`,
        ),
      ].join("\n"),
    ),
    ...(more > 0 ? [`${more} more. Use more words to find others.`] : []),
    `${WARNING} To read on, give a conversation and the message to start from.`,
  ].join("\n\n");
}

function pageOf(messages: Message[], from: number, maxChars: number): string {
  const parts: string[] = [];
  let length = 0;
  let next = from - 1;
  for (; next < messages.length; next++) {
    const text = writtenIn(messages[next]);
    if (!text) continue;
    const isLong = text.length > MAX_MESSAGE_CHARS;
    const shown = isLong
      ? `${text.slice(0, MAX_MESSAGE_CHARS).toWellFormed()}… [cut]`
      : text;
    if (parts.length > 0 && length + shown.length > maxChars) break;
    parts.push(`message ${next + 1}, ${messages[next].role}:\n${shown}`);
    length += shown.length;
  }
  if (parts.length === 0) return "There are no messages from there on.";
  return [
    ...parts,
    next < messages.length
      ? `${WARNING} It goes on from message ${next + 1}.`
      : `${WARNING} That is the end.`,
  ].join("\n\n");
}

/** Lets an agent look up what was said before, instead of asking again. */
export function searchConversationsTool(
  past: () => PastConversations | undefined,
): Tool {
  return defineTool({
    name: "search_conversations",
    description:
      "Search what the user and the assistant wrote in earlier conversations about this folder, and in the summarized part of this one. Use it when the user refers to something you do not have, such as an earlier decision, and not for what is in files.",
    input: z.object({
      query: nonEmptyText(
        "A few distinctive words that were probably used, without filler words.",
      ).optional(),
      conversation: nonEmptyText(
        "Read this conversation from the results, instead of searching.",
      ).optional(),
      from: positiveInteger("Its first message to read. Default 1.").optional(),
    }),
    readOnly: true,
    effect: () => ({ kind: "none" }),
    run: async ({ query, conversation, from = 1 }, { maxOutputChars }) => {
      const saved = past();
      if (!saved) throw new Error("Saved conversations are not available.");
      if (conversation) {
        const messages = saved.read(conversation);
        if (!messages)
          throw new Error(
            `There is no conversation '${conversation}'. Search first.`,
          );
        const maxChars = Math.min(MAX_CHARS, maxOutputChars ?? Infinity);
        return hideSecrets(pageOf(messages, from, maxChars));
      }
      if (!query) throw new Error("Give a query, or a conversation to read.");
      return hideSecrets(listOf(saved.search(query)));
    },
  });
}
