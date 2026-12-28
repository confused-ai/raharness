import { cutMiddle } from "../tools/output";
import type {
  AssistantBlock,
  AssistantMessage,
  Message,
  ToolResultBlock,
  UserMessage,
} from "../types";
import type { HistoryLimits } from "./budget";
import { messageSize } from "./message-size";
import { TurnState } from "./turn-state";

export const CLEARED_TOOL_RESULT =
  "[Older tool output removed to fit the context limit. Run the tool again if you need it.]";
const CLEARED_INPUT =
  "[Older input removed to fit the context limit. The call itself had all of it.]";

/** Compacting goes this far below the limit, so that it is needed only rarely. */
const TARGET = 0.5;
/** Above this, clearing would soon be needed again, so whole steps have to go. */
const CROWDED = 0.7;
/** Fewer old steps than this are not worth it: the newest one is what is large. */
const MIN_OLD_STEPS = 0.2;
/** What the user's message may take. The rest is for the work on it. */
const MAX_REQUEST = 0.6;

const NOTE_SHARE = 0.1;
const MIN_NOTE_CHARS = 400;
const MAX_NOTE_CHARS = 3_000;

/** Paths, names and short commands stay readable. */
const MAX_OLD_INPUT_CHARS = 200;
const MAX_OLD_TEXT_CHARS = 1_000;
/** What is left of a result, however many there are in one step. */
const MIN_RESULT_CHARS = 100;

// Remembered because messages never change once they are in a conversation.
const strippedMessages = new WeakMap<Message, Message[]>();

/**
 * A thinking block is only valid while everything before it is unchanged, so
 * blocks that follow an edited message must not be sent back to the model.
 * Returns no message if nothing else was in it.
 */
export function withoutThinking(message: Message): Message[] {
  if (message.role !== "assistant") return [message];
  let stripped = strippedMessages.get(message);
  if (!stripped) {
    // Names what to keep: old transcripts have more kinds of thinking blocks.
    const content = message.content.filter(
      ({ type }) => type === "text" || type === "tool_use",
    );
    if (content.length === message.content.length) stripped = [message];
    else stripped = content.length > 0 ? [{ ...message, content }] : [];
    strippedMessages.set(message, stripped);
  }
  return stripped;
}

/** Whether a text is only a mark for removed text. Models copy those. */
export const isClearedText = (text: string): boolean =>
  [CLEARED_TOOL_RESULT, CLEARED_INPUT].includes(text.trim());

/** How long the note about the state of the turn may be. */
export const maxNoteChars = ({ maxHistoryChars }: HistoryLimits): number =>
  Math.min(
    MAX_NOTE_CHARS,
    Math.max(MIN_NOTE_CHARS, Math.floor(maxHistoryChars * NOTE_SHARE)),
  );

const toolResults = ({ content }: Message): ToolResultBlock[] =>
  typeof content === "string"
    ? []
    : (content as { type: string }[]).filter(
        (block): block is ToolResultBlock => block.type === "tool_result",
      );

/** Changes the results of a message. Returns the same message if none changes. */
function mapResults(
  message: Message,
  change: (result: ToolResultBlock, index: number) => string,
): Message {
  const results = toolResults(message);
  const contents = results.map(change);
  if (contents.every((content, index) => content === results[index].content))
    return message;
  return {
    ...message,
    role: "user",
    content: results.map((result, index) => ({
      ...result,
      content: contents[index],
    })),
  };
}

/** Also removes the images that the results came with. */
function clearResults(message: Message): Message {
  const cleared = mapResults(message, ({ content }) =>
    content.length > CLEARED_TOOL_RESULT.length ? CLEARED_TOOL_RESULT : content,
  );
  if (cleared.role !== "user" || !cleared.attachments) return cleared;
  const { attachments: images, ...rest } = cleared;
  return rest;
}

function clearInput(value: unknown): unknown {
  if (typeof value === "string")
    return value.length > MAX_OLD_INPUT_CHARS ? CLEARED_INPUT : value;
  if (Array.isArray(value)) return value.map(clearInput);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      key === "path" ? inner : clearInput(inner),
    ]),
  );
}

function clearBlock(block: AssistantBlock): AssistantBlock {
  if (block.type === "tool_use")
    return { ...block, input: clearInput(block.input) };
  if (block.type === "text")
    return { ...block, text: cutMiddle(block.text, MAX_OLD_TEXT_CHARS) };
  return block;
}

/** Shortens what the model wrote: long texts, and long inputs of its calls. */
function clearReply(message: AssistantMessage): AssistantMessage {
  const cleared = { ...message, content: message.content.map(clearBlock) };
  return messageSize(cleared) < messageSize(message) ? cleared : message;
}

/** The most that each may have, if short ones leave their share to long ones. */
function fairShare(sizes: number[], room: number): number {
  let left = room;
  const ascending = sizes.toSorted((a, b) => a - b);
  for (const [index, size] of ascending.entries()) {
    const share = left / (sizes.length - index);
    if (size > share) return share;
    left -= size;
  }
  return Infinity;
}

const sizeInRequest = (text: string): number => JSON.stringify(text).length;

/** Cuts a text so that it takes at most `maxChars` in a request. */
function cutToSize(text: string, maxChars: number): string {
  let chars = maxChars;
  let cut = text;
  // Line breaks and quotes take two characters there.
  while (sizeInRequest(cut) > maxChars && chars > MIN_RESULT_CHARS) {
    chars *= 0.9;
    cut = cutMiddle(text, Math.floor(chars));
  }
  return cut;
}

/** Cuts the user's text and the text files that were added to it. */
function cutRequest(request: UserMessage, maxChars: number): UserMessage {
  const { content, attachments } = request;
  if (typeof content !== "string") return request;
  const lengths = [
    content,
    ...(attachments ?? []).flatMap((file) =>
      "text" in file ? [file.text] : [],
    ),
  ].map(sizeInRequest);
  const others =
    messageSize(request) - lengths.reduce((sum, length) => sum + length, 0);
  const share = Math.max(
    MIN_RESULT_CHARS,
    fairShare(lengths, maxChars - others),
  );
  return {
    ...request,
    content: cutToSize(content, share),
    attachments: attachments?.map((file) =>
      "text" in file ? { ...file, text: cutToSize(file.text, share) } : file,
    ),
  };
}

export type CompactedTurn = {
  /** The same array if nothing had to be changed. */
  messages: Message[];
  clearedToolResults: number;
  droppedSteps: number;
};

/**
 * Makes a turn fit the limits if no summary does: because it failed, or because
 * the newest results are what is large. It follows the turn from its start, as the
 * requests did, and compacts it at the same points every time. So consecutive
 * requests start the same, and the provider's cache is reused.
 *
 * At each point it goes only as far as needed: first old results are cleared,
 * then what the model wrote is shortened, then whole old steps are dropped. The
 * newest step is only shortened if it does not fit otherwise. The user's
 * message always stays, and the newest result gets a note on the state of the
 * work.
 */
export function compactTurn(
  turn: Message[],
  limits: HistoryLimits,
  /** Already knows the steps of this turn that a summary replaced. */
  state = new TurnState(),
): CompactedTurn {
  const { maxHistoryChars: maxChars, maxHistoryMessages: maxMessages } = limits;
  if (
    turn.length <= maxMessages &&
    turn.reduce((sum, message) => sum + messageSize(message), 0) <= maxChars
  )
    return {
      messages: turn,
      clearedToolResults: 0,
      droppedSteps: 0,
    };

  const result: (Message | undefined)[] = [...turn];
  let size = 0;
  let count = 0;
  let clearedToolResults = 0;
  let droppedSteps = 0;
  let firstChange = Infinity;
  let lastCompaction = -1;
  // Nothing before these is looked at again, so the whole takes linear time.
  let nextResults = 0;
  let nextReply = 0;
  let nextStep = 1;

  const sizeAt = (index: number): number => {
    const message = result[index];
    return message ? messageSize(message) : 0;
  };
  const change = (index: number, message: Message | undefined): void => {
    if (message === result[index]) return;
    size -= sizeAt(index);
    if (!message) count--;
    result[index] = message;
    size += sizeAt(index);
    firstChange = Math.min(firstChange, index);
  };

  const clearOldResults = (newest: number): void => {
    for (; nextResults < newest && size > maxChars * TARGET; nextResults++) {
      const before = result[nextResults];
      if (!before) continue;
      const after = clearResults(before);
      change(nextResults, after);
      const old = toolResults(before);
      clearedToolResults += toolResults(after).filter(
        ({ content }, index) => content !== old[index].content,
      ).length;
    }
  };
  const clearOldReplies = (newest: number): void => {
    for (; nextReply < newest - 1 && size > maxChars * TARGET; nextReply++) {
      const message = result[nextReply];
      if (message?.role === "assistant") change(nextReply, clearReply(message));
    }
  };
  const dropOldSteps = (newest: number): void => {
    const oldSteps =
      size - sizeAt(0) - sizeAt(newest) - (newest > 0 ? sizeAt(newest - 1) : 0);
    const isTooLarge =
      size > maxChars * CROWDED && oldSteps >= maxChars * MIN_OLD_STEPS;
    if (!isTooLarge && count <= maxMessages) return;
    while (
      nextStep < newest - 1 &&
      (size > maxChars * TARGET || count > maxMessages * TARGET)
    ) {
      // A reply goes together with the results of its calls.
      do change(nextStep++, undefined);
      while (nextStep < newest - 1 && turn[nextStep].role !== "assistant");
      droppedSteps++;
    }
  };
  const shortenRequest = (): void => {
    const room = Math.floor(maxChars * MAX_REQUEST);
    if (turn[0].role === "user" && sizeAt(0) > room)
      change(0, cutRequest(turn[0], room));
  };
  const shortenNewestResults = (newest: number, room: number): void => {
    const results = toolResults(turn[newest]);
    const lengths = results.map(({ content }) => sizeInRequest(content));
    const others = size - lengths.reduce((sum, length) => sum + length, 0);
    const share = Math.max(MIN_RESULT_CHARS, fairShare(lengths, room - others));
    change(
      newest,
      mapResults(turn[newest], ({ content }) => cutToSize(content, share)),
    );
  };

  for (const [newest, message] of turn.entries()) {
    state.add(message);
    size += messageSize(message);
    count++;
    // Requests are only sent after a user message.
    if (message.role !== "user" || (size <= maxChars && count <= maxMessages))
      continue;
    lastCompaction = newest;
    clearOldResults(newest);
    clearOldReplies(newest);
    dropOldSteps(newest);

    const results = toolResults(message);
    const note = results.length > 0 ? state.note(maxNoteChars(limits)) : "";
    const room = maxChars - JSON.stringify(note).length;
    if (size > room) shortenRequest();
    if (size > room && results.length > 0) shortenNewestResults(newest, room);
    const reply = result[newest - 1];
    if (size > room && reply?.role === "assistant")
      change(newest - 1, clearReply(reply));
    if (note)
      change(
        newest,
        mapResults(result[newest] ?? message, ({ content }, index) =>
          index === results.length - 1 ? `${content}\n\n${note}` : content,
        ),
      );
  }

  return {
    clearedToolResults,
    droppedSteps,
    messages: result.flatMap((message, index) => {
      if (!message) return [];
      // Thinking from after the last compaction was produced with these messages.
      return index > firstChange && index < lastCompaction
        ? withoutThinking(message)
        : [message];
    }),
  };
}
