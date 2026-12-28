import type { Attachment, Message } from "../types";

/** About what an image costs in a request, counted like text. */
const IMAGE_CHARS = 6_000;
/** A PDF file costs much less than its size, as models only see its pages. */
const PDF_CHARS_PER_CHAR = 1 / 20;

// Messages never change once they are in a conversation, and every request looks
// at all of them again, so what is worked out about each is remembered.
const sizes = new WeakMap<Message, number>();

export const attachedChars = (attachment: Attachment): number =>
  "data" in attachment ? attachment.data.length : 0;

function attachmentSize(attachment: Attachment): number {
  if ("text" in attachment) return JSON.stringify(attachment).length;
  return attachment.mediaType.startsWith("image/")
    ? IMAGE_CHARS
    : Math.max(attachment.data.length * PDF_CHARS_PER_CHAR, IMAGE_CHARS);
}

const attachmentsOf = (message: Message): Attachment[] =>
  (message.role === "user" && message.attachments) || [];

export function messageSize(message: Message): number {
  let size = sizes.get(message);
  if (size === undefined) {
    const { role, content } = message;
    size = attachmentsOf(message).reduce(
      (sum, attachment) => sum + attachmentSize(attachment),
      JSON.stringify({ role, content }).length,
    );
    sizes.set(message, size);
  }
  return size;
}

/** Whether the size is only a guess, as it is with images and PDF files. */
export const isSizeGuessed = (message: Message): boolean =>
  attachmentsOf(message).some((attachment) => "data" in attachment);
