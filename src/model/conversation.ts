import { AsyncLocalStorage } from "node:async_hooks";

const current = new AsyncLocalStorage<string>();

/** For requests that are not part of a conversation, such as a check of a model. */
const outside = crypto.randomUUID();

/** Requests made by `action` count as part of the conversation with this id. */
export const inConversation = <T>(id: string, action: () => T): T =>
  current.run(id, action);

export const conversationId = (): string => current.getStore() ?? outside;
