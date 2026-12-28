import type {
  Attachment,
  Glimpse,
  Message,
  ToolResultBlock,
  ToolUseBlock,
} from "../types";
import type { AgentTurn } from "../agent/turn";
import type { Usage } from "../usage";
import type { Command } from "./commands";
import type { Mode } from "./permissions";

/** What the user sent. */
export type UserText = { text: string; attachments: Attachment[] };

/** An agent that works for another one, or that checks a goal. */
export type Helper = { id: string; name: string; task: string };

/** What the status line shows. */
export type Status = {
  agent: string;
  model: string;
  tools: number;
  mode: Mode;
  /** Settings of the model that are not the default, such as "effort high". */
  settings: string[];
  /** Used by the conversation so far. */
  tokens: number;
  /** What that has cost, as text. Undefined if it is not known, or nothing. */
  cost?: string;
  /** From 0 to 1: how full the conversation is before older messages are summarized. */
  context: number;
};

export const describeStatus = ({
  agent,
  model,
  tools,
}: Pick<Status, "agent" | "model" | "tools">): string =>
  `Agent: ${agent}, on ${model}, with ${tools} tools.`;

/** The reply as data, for other programs. */
export type EndedReply = Pick<AgentTurn, "text" | "stopReason" | "verdict"> & {
  usage: Usage;
  /** What --resume takes. Undefined if the conversation is not saved. */
  conversation?: string;
};

export type ApprovalRequest = {
  call: ToolUseBlock;
  reason: string;
  helper?: Helper;
  /** What "don't ask again" would cover, if it can be offered. */
  scope?: string;
};
export type Approval =
  | { approved: true; always: boolean }
  /** `feedback` tells the agent what to do instead. */
  | {
      approved: false;
      feedback: string;
      /** Who declined, if it was not the user. */
      by?: string;
    };

/** What the user can do at any time, also while an agent works. */
export type Controls = {
  /** Stops the reply, or quits if there is none. */
  interrupt: () => void;
  /** Stops the reply, as what is waiting should be answered now. */
  answerNext: () => void;
  nextMode: () => void;
  /** A key was pressed, so a message may soon be sent. */
  typing?: () => void;
};

/**
 * Everything the user sees and answers. The rest of the CLI only talks to this,
 * so the full-screen interface and the plain one for scripts behave the same.
 */
export interface View {
  /** Everything is loaded; messages can be typed from now on. */
  open(
    commands: Command[],
    status: () => Status,
    /** What the user wrote in earlier conversations, oldest first. */
    earlierMessages: () => string[],
  ): void;
  /** The menu shows these from now on. */
  commandsChanged(commands: Command[]): void;
  /** The next message, or undefined when the input has ended or on the signal. */
  message(signal?: AbortSignal): Promise<UserText | undefined>;
  /** What was sent since the agent began to work, for its next step. */
  sentMeanwhile(): UserText | undefined;
  /** Asks about one call at a time. Declines when the signal is aborted. */
  approve(request: ApprovalRequest, signal: AbortSignal): Promise<Approval>;
  /** A call that needs approval runs without a question. */
  allowed(call: ToolUseBlock, helper?: Helper): Promise<void>;
  /**
   * Lets the user pick a choice, or write something with the last one.
   * Undefined if there is no answer.
   */
  choose(
    title: string,
    choices: string[],
    signal: AbortSignal,
  ): Promise<{ choice: number; text: string } | undefined>;

  /** The answer to a command, or something worth knowing. */
  note(text: string): void;
  problem(text: string): void;
  /** Another saved conversation goes on. */
  conversationOpened(messages: Message[]): void;

  /** Agents start working. These tell what they have used so far. */
  workStarted(tokens: () => number, cost?: () => string | undefined): void;
  /**
   * The user stopped the work; it ends as soon as it can. `answersNext`: for
   * the messages that are waiting.
   */
  workStopping(answersNext?: boolean): void;
  workEnded(): void;
  replyStarted(): void;
  replyText(chunk: string): void;
  /** Shows what is being worked on while there is nothing to read yet. */
  glimpse?(glimpse: Glimpse): void;
  /** `notice` says why the reply is not complete. */
  replyEnded(
    usage: string,
    notice: string | undefined,
    reply: EndedReply,
  ): void;
  toolStarted(call: ToolUseBlock, helper?: Helper): void;
  /** The latest lines of a call that is still running. */
  toolOutput(call: ToolUseBlock, latest: string[]): void;
  toolEnded(call: ToolUseBlock, result: ToolResultBlock, helper?: Helper): void;
  helperStarted(helper: Helper): void;
  /** `problem` says why it did not finish. */
  helperEnded(helper: Helper, problem?: string): void;

  close(): Promise<void>;
}
