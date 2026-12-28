import { messageText } from "../message-text";
import { findProgram } from "../outside-programs";
import type { Message } from "../types";

const lastReply = (messages: Message[]): string =>
  messages
    .filter(({ role }) => role === "assistant")
    .map((message) => messageText(message).trim())
    .findLast(Boolean) ?? "";

/** Through the system, or else through the terminal, which also works over SSH. */
function copy(text: string): string | undefined {
  const program =
    process.platform === "darwin" && !Bun.env.SSH_CONNECTION
      ? findProgram("pbcopy")
      : undefined;
  if (program) {
    const { success } = Bun.spawnSync([program], { stdin: Buffer.from(text) });
    if (success) return "Copied the last reply.";
  }
  if (!process.stdout.isTTY) return undefined;
  process.stdout.write(
    `\u001b]52;c;${Buffer.from(text).toString("base64")}\u0007`,
  );
  return "Sent the last reply to the terminal's clipboard. Some terminals do not allow this.";
}

/** Runs /copy. Returns undefined for other input. */
export function copyCommand(
  input: string,
  messages: Message[],
): string | undefined {
  if (input.toLowerCase() !== "/copy") return undefined;
  const text = lastReply(messages);
  if (!text) return "There is no reply to copy yet.";
  return copy(text) ?? "There is no clipboard to copy to.";
}
