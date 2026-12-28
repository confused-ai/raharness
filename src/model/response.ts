import type {
  CallWarning,
  FinishReason,
  LanguageModelUsage,
  TextStreamPart,
  ToolSet,
} from "ai";
import type {
  AssistantBlock,
  Glimpse,
  ModelResponse,
  TextBlock,
  ThinkingBlock,
  ToolUseBlock,
} from "../types";
import type { Usage } from "../usage";
import { ModelError } from "./errors";

type StreamPart = TextStreamPart<ToolSet>;

function toUsage(usage: LanguageModelUsage): Usage {
  const {
    cacheReadTokens = 0,
    cacheWriteTokens = 0,
    noCacheTokens,
  } = usage.inputTokenDetails;
  return {
    inputTokens:
      noCacheTokens ??
      Math.max(
        (usage.inputTokens ?? 0) - cacheReadTokens - cacheWriteTokens,
        0,
      ),
    outputTokens: usage.outputTokens ?? 0,
    cacheReadTokens,
    cacheWriteTokens,
  };
}

/** What gateways say in place of the word that their provider's API has for it. */
const FILTERED = /^(content[ _-]?filter(ed)?|guardrail_intervened)$/i;

/** Without a reason the reply was cut off: the reason comes after all content. */
function toStopReason(
  reason: FinishReason,
  rawReason: string | undefined,
  hasToolCalls: boolean,
): string {
  switch (reason) {
    case "stop":
      // Some providers say this also when they want tools to be used.
      return hasToolCalls ? "tool_use" : "end_turn";
    case "tool-calls":
      return "tool_use";
    case "length":
      return "max_tokens";
    case "content-filter":
      return "refusal";
    default:
      if (rawReason && FILTERED.test(rawReason)) return "refusal";
      if (rawReason && reason !== "interrupted") return rawReason;
      throw new ModelError(
        "Model API stream ended before the response was complete.",
        { transient: true },
      );
  }
}

/**
 * Collects a streamed reply. Throws unless it is complete. The input of tool
 * calls is what the model sent, valid or not.
 */
export async function readResponse(
  stream: AsyncIterable<StreamPart>,
  onText: (text: string) => void,
  onWarnings: (warnings: CallWarning[]) => void = () => undefined,
  onGlimpse: (glimpse: Glimpse) => void = () => undefined,
): Promise<ModelResponse> {
  const content: AssistantBlock[] = [];
  const texts = new Map<string, TextBlock>();
  const thoughts = new Map<string, ThinkingBlock>();
  const calls = new Map<string, ToolUseBlock>();

  /** Finds the block that a part belongs to, or starts it. */
  const open = <Block extends AssistantBlock>(
    blocks: Map<string, Block>,
    id: string,
    create: () => Block,
    providerMetadata?: Block["providerMetadata"],
  ): Block => {
    let block = blocks.get(id);
    if (!block) {
      block = create();
      blocks.set(id, block);
      content.push(block);
    }
    if (providerMetadata)
      block.providerMetadata = {
        ...block.providerMetadata,
        ...providerMetadata,
      };
    return block;
  };
  const openCall = (id: string, name: string): ToolUseBlock =>
    open(calls, id, () => ({ type: "tool_use", id, name, input: "" }));

  for await (const part of stream) {
    switch (part.type) {
      case "start-step":
        onWarnings(part.warnings);
        break;
      case "text-start":
      case "text-delta":
      case "text-end": {
        const block = open(
          texts,
          part.id,
          () => ({ type: "text", text: "" }),
          part.providerMetadata,
        );
        if (part.type === "text-delta") {
          block.text += part.text;
          onText(part.text);
        } else if (part.type === "text-end") texts.delete(part.id);
        break;
      }
      case "reasoning-start":
      case "reasoning-delta":
      case "reasoning-end": {
        const block = open(
          thoughts,
          part.id,
          () => ({ type: "thinking", thinking: "" }),
          part.providerMetadata,
        );
        if (part.type === "reasoning-delta") {
          block.thinking += part.text;
          onGlimpse({ kind: "thought", text: part.text });
        } else if (part.type === "reasoning-end") thoughts.delete(part.id);
        break;
      }
      case "tool-input-start":
        openCall(part.id, part.toolName);
        break;
      case "tool-input-delta": {
        const call = calls.get(part.id);
        if (call)
          onGlimpse({
            kind: "call",
            id: call.id,
            name: call.name,
            chunk: part.delta,
          });
        break;
      }
      case "tool-call": {
        const call = openCall(part.toolCallId, part.toolName);
        call.providerMetadata = part.providerMetadata;
        // Input that is not valid JSON arrives as the raw text; see repair.ts.
        call.input = part.input;
        break;
      }
      case "error":
        throw part.error;
      case "finish": {
        const stopReason = toStopReason(
          part.finishReason,
          part.rawFinishReason,
          calls.size > 0,
        );
        return {
          content: content.filter(isMeaningful),
          stop_reason: stopReason,
          usage: toUsage(part.totalUsage),
        };
      }
    }
  }
  throw new ModelError(
    "Model API stream ended before the response was complete.",
    {
      transient: true,
    },
  );
}

/** Providers reject empty text. Empty thinking can still carry a signature. */
function isMeaningful(block: AssistantBlock): boolean {
  if (block.type === "text") return block.text !== "";
  if (block.type === "thinking")
    return block.thinking !== "" || block.providerMetadata !== undefined;
  return true;
}
