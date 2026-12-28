import type {
  AssistantModelMessage,
  ModelMessage,
  ToolModelMessage,
  UserModelMessage,
} from "ai";
import type {
  AssistantBlock,
  Attachment,
  Message,
  ToolResultBlock,
} from "../types";
import type { ConnectedModel } from "./providers";

const COMMON_TOOL_CALL_ID = /^[\w-]{1,64}$/;

type AssistantPart = Exclude<AssistantModelMessage["content"], string>[number];
type UserPart = Exclude<UserModelMessage["content"], string>[number];

/** Each file follows its label, so that the message can refer to it. */
function attachedParts(attachment: Attachment): UserPart[] {
  const { label, path } = attachment;
  const name = path ? `${label} (${path})` : label;
  if ("text" in attachment)
    return [
      { type: "text", text: `${name}\n<file>\n${attachment.text}\n</file>` },
    ];
  const { mediaType, data } = attachment;
  return [
    { type: "text", text: name },
    { type: "file", mediaType, data },
  ];
}

/**
 * Claude goes on thinking in the middle of a turn, also if it is told not to, as
 * long as its last message has thoughts. The API accepts that they are left out.
 */
export function withoutThoughts(messages: Message[]): Message[] {
  return messages.flatMap((message): Message | Message[] => {
    if (message.role !== "assistant") return message;
    const content = message.content.filter(({ type }) => type !== "thinking");
    return content.length > 0 ? { ...message, content } : [];
  });
}

/**
 * Converts the harness's messages to the SDK's. Marks where the provider should
 * cache: at the last two user messages. The older mark is where the previous
 * request ended, so its cache entry is found again.
 */
export function toModelMessages(
  messages: Message[],
  {
    cacheMark,
    toolCallId = COMMON_TOOL_CALL_ID,
  }: Pick<ConnectedModel, "cacheMark" | "toolCallId"> = {},
): ModelMessage[] {
  const toolNames = new Map<string, string>();
  const marked = new Set(
    messages.filter(({ role }) => role === "user").slice(-2),
  );

  /** A saved conversation may have ids from a provider with other rules. */
  const acceptedId = (id: string): string =>
    toolCallId.test(id)
      ? id
      : Bun.hash(id).toString(36).padStart(9, "0").slice(0, 9);

  const assistantPart = (block: AssistantBlock): AssistantPart => {
    const providerOptions = block.providerMetadata;
    switch (block.type) {
      case "text":
        return { type: "text", text: block.text, providerOptions };
      case "thinking":
        return { type: "reasoning", text: block.thinking, providerOptions };
      case "tool_use":
        toolNames.set(block.id, block.name);
        return {
          type: "tool-call",
          toolCallId: acceptedId(block.id),
          toolName: block.name,
          input: block.input,
          providerOptions,
        };
    }
  };

  const toolResult = (
    block: ToolResultBlock,
  ): ToolModelMessage["content"][number] => ({
    type: "tool-result",
    toolCallId: acceptedId(block.tool_use_id),
    toolName: toolNames.get(block.tool_use_id) ?? "unknown",
    output: {
      type: block.is_error ? "error-text" : "text",
      value: block.content,
    },
  });

  return messages.flatMap((message): ModelMessage | ModelMessage[] => {
    if (message.role === "assistant")
      return { role: "assistant", content: message.content.map(assistantPart) };

    const providerOptions = marked.has(message) ? cacheMark : undefined;
    const { content, attachments = [] } = message;
    if (typeof content === "string")
      return {
        role: "user",
        content:
          attachments.length > 0
            ? [
                ...attachments.flatMap(attachedParts),
                { type: "text", text: content },
              ]
            : content,
        providerOptions,
      };
    const results = content.filter((block) => block.type === "tool_result");
    if (results.length > 0 && attachments.length > 0)
      // Not every provider takes images in a result, but all that take images
      // do so from the user.
      return [
        { role: "tool", content: results.map(toolResult) },
        {
          role: "user",
          content: attachments.flatMap(attachedParts),
          providerOptions,
        },
      ];
    if (results.length > 0)
      return {
        role: "tool",
        content: results.map(toolResult),
        providerOptions,
      };
    return {
      role: "user",
      content: content.filter((block) => block.type === "text"),
      providerOptions,
    };
  });
}
