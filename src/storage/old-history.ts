import { Database } from "bun:sqlite";
import type { Conversation, Message } from "../types";

type OldSession = {
  id: string;
  workspace: string;
  summary: string | null;
  summarized_count: number;
  updated_at: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
};

export type OldConversation = {
  id: string;
  workspace: string;
  updatedAt: number;
  /** Reads the messages, so only call it for conversations that are needed. */
  load: () => Conversation;
};

/** Earlier versions kept everything in one SQLite file. It is only read here. */
export function* readOldHistory(file: string): Generator<OldConversation> {
  const old = new Database(file, { readonly: true });
  try {
    const sessions = old
      .query<OldSession, []>("SELECT * FROM sessions ORDER BY updated_at")
      .all();
    const messagesOf = old.query<
      { role: Message["role"]; content: string },
      [string]
    >(
      "SELECT role, content FROM messages WHERE session_id = ? ORDER BY position",
    );
    for (const session of sessions)
      yield {
        id: session.id,
        workspace: session.workspace,
        updatedAt: session.updated_at,
        load: () => {
          const messages = messagesOf
            .all(session.id)
            .map(
              ({ role, content }) =>
                ({ role, content: JSON.parse(content) }) as Message,
            );
          return {
            messages,
            summary: session.summary ?? undefined,
            summarizedCount: session.summarized_count,
            thinkingFrom: messages.length,
            usage: {
              inputTokens: session.input_tokens,
              outputTokens: session.output_tokens,
              cacheReadTokens: session.cache_read_tokens,
              cacheWriteTokens: session.cache_write_tokens,
            },
          };
        },
      };
  } finally {
    old.close();
  }
}
