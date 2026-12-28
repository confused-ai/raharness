import type { Message } from "./types";

/** What a message says, without thinking, tool calls and their results. */
export const messageText = ({ content }: Message): string =>
  typeof content === "string"
    ? content
    : content
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .filter(Boolean)
        .join("\n\n");
