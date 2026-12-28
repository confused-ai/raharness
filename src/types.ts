import type { ProviderMetadata } from "ai";
import type { Price } from "./model/prices";
import type { ToolCallStyle } from "./model/profile";
import type { ProviderName } from "./model/providers";
import type { ModelSettings } from "./settings";
import type { Usage } from "./usage";

/**
 * `providerMetadata` is data that the provider attached to a block, such as the
 * signature of its thinking, and expects back unchanged.
 */
export type TextBlock = {
  type: "text";
  text: string;
  providerMetadata?: ProviderMetadata;
};

export type ThinkingBlock = {
  type: "thinking";
  thinking: string;
  providerMetadata?: ProviderMetadata;
};

export type ToolUseBlock = {
  type: "tool_use";
  id: string;
  name: string;
  input: unknown;
  /** Why this call cannot run, if the model did not write a usable one. */
  problem?: string;
  providerMetadata?: ProviderMetadata;
};

export type ToolResultBlock = {
  type: "tool_result";
  tool_use_id: string;
  content: string;
  is_error?: boolean;
};

export type AssistantBlock = TextBlock | ThinkingBlock | ToolUseBlock;

/** A file that the user added. `label` is what stands for it in the message. */
export type Attachment = { label: string; path?: string } & (
  | { text: string }
  /** An image or a PDF file, in base64. */
  | { mediaType: string; data: string }
);

/** What the user typed is a plain string; blocks are added by the harness. */
export type UserMessage = {
  role: "user";
  /** Of the user, or images that a tool opened if there are results. */
  attachments?: Attachment[];
  content: string | TextBlock[] | ToolResultBlock[];
};

export type AssistantMessage = {
  role: "assistant";
  content: AssistantBlock[];
};

export type Message = UserMessage | AssistantMessage;

export type ModelResponse = {
  content: AssistantBlock[];
  /** end_turn, tool_use, max_tokens, refusal, or the provider's own word for it. */
  stop_reason: string;
  usage: Usage;
};

export type Conversation = {
  /** The full transcript. It only grows: summaries never remove anything from it. */
  messages: Message[];
  /** Sent in place of the first `summarizedCount` messages. */
  summary?: string;
  summarizedCount: number;
  /** Thinking in messages before this index is not sent again; see history.ts. */
  thinkingFrom: number;
  /** The system prompt of the latest turn. Not saved; thinking depends on it too. */
  system?: string;
  usage: Usage;
  /** For a copy of another conversation: how many messages come from that one. */
  copiedCount?: number;
};

export type HarnessConfig = {
  provider: ProviderName;
  model: string;
  /** Not set when the provider needs no key, or finds its credentials itself. */
  apiKey?: string;
  /** Not set when the provider's own address is used. */
  baseUrl?: string;
  /** Extra headers for every model request. */
  headers: Record<string, string>;
  modelSettings: ModelSettings;
  /** Used in this order when a model stays unavailable. */
  fallbacks: HarnessConfig[];
  /** Decides in auto mode what can run without asking. Default: the model itself. */
  judge?: HarnessConfig;
  requestTimeoutMs: number;
  /** Not set: as many as suit the model. */
  maxTokens?: number;
  /** The model's context window. Found out by itself if not set; see profile.ts. */
  contextTokens?: number;
  /** Whether calls that the model writes into its text count. */
  toolCalls?: ToolCallStyle;
  maxRetries: number;
  maxAgentSteps: number;
  /** For one user message, over all agents that work on it. */
  maxTurnTokens: number;
  /** In dollars, for one user message. Not set: no limit. */
  maxTurnCost?: number;
  /** In dollars, for everything that this user does in a day. */
  maxDayCost?: number;
  /** What the user said that models cost, by name. */
  prices: Map<string, Price>;
  toolTimeoutMs: number;
  /** For one check of the project, before and after the work. 0: no checks. */
  checkTimeoutMs: number;
  maxToolConcurrency: number;
  maxToolCallsPerStep: number;
  /** How old a known result may be to take the place of a call. 0: every call runs. */
  reuseMinutes: number;
  maxHistoryChars: number;
  maxHistoryMessages: number;
  /** Of MCP servers and plugins. With more, they are loaded when needed. */
  maxVisibleTools: number;
};

/**
 * Asks the user about a tool call. Only `true` approves; a text declines it and
 * tells the model what to do instead.
 */
export type ToolApproval = (
  call: ToolUseBlock,
  reason: string,
) => Promise<boolean | string>;

export function responseText({ content }: ModelResponse): string {
  return content
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("");
}

/** A sign of what a model is doing, before there is something to read. */
export type Glimpse =
  | { kind: "thought"; text: string }
  /** `chunk` is the next part of the call's input, as JSON text. */
  | { kind: "call"; id: string; name: string; chunk: string };
