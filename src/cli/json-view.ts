import { Writable } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { hideSecrets } from "../secrets";
import type { Message, ToolResultBlock, ToolUseBlock } from "../types";
import type { Command } from "./commands";
import { UserInput } from "./input";
import type {
  Approval,
  ApprovalRequest,
  Controls,
  EndedReply,
  Helper,
  Status,
  UserText,
  View,
} from "./view";

/** What a line of input says, if it is an object in JSON. Otherwise it is text. */
function fieldsOf(line: string): Record<string, unknown> | undefined {
  if (!line.trimStart().startsWith("{")) return undefined;
  try {
    return JSON.parse(line) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

const clean = (text: string): string => stripVTControlCharacters(text).trim();

/** Tools can meet secrets, and this output often ends up in a log. */
const withoutSecrets = (value: unknown): unknown =>
  typeof value === "string"
    ? hideSecrets(value)
    : Array.isArray(value)
      ? value.map(withoutSecrets)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value).map(([key, each]) => [
              key,
              withoutSecrets(each),
            ]),
          )
        : value;

/**
 * For other programs: every line of the output is an object in JSON, and its
 * `type` says what happened. Each line of input is a message, as text or as
 * `{"text": "..."}`, and is followed by one `done`.
 */
export class JsonView implements View {
  private input: UserInput | undefined;
  /** Whether a message was taken of which `done` has not been said. */
  private isBusy = false;
  private isOk = true;

  constructor(
    private readonly controls: Controls,
    private readonly write = (line: string): void =>
      void process.stdout.write(line),
  ) {}

  open(_commands: Command[], status: () => Status): void {
    // Prompts are for people. What is asked, an event says.
    const nowhere = new Writable({
      write: (_chunk, _encoding, next) => next(),
    });
    this.input = new UserInput(process.stdin, nowhere, this.controls.interrupt);
    const { agent, model, tools, mode } = status();
    this.emit("ready", { agent, model, tools, mode });
  }

  commandsChanged(): void {}

  async message(signal?: AbortSignal): Promise<UserText | undefined> {
    this.finish();
    const line = await this.input?.message("", signal);
    if (line === undefined) return undefined;
    this.isBusy = true;
    this.isOk = true;
    const text = fieldsOf(line)?.text;
    return { text: typeof text === "string" ? text : line, attachments: [] };
  }

  /** The lines of a program are answered one after the other. */
  sentMeanwhile(): undefined {
    return undefined;
  }

  /** The next line answers: `{"approve": true}`, or `y`. */
  async approve(
    { call, reason, helper }: ApprovalRequest,
    signal: AbortSignal,
  ): Promise<Approval> {
    this.emit("approval", {
      ...this.describe(call, helper),
      input: withoutSecrets(call.input),
      reason,
    });
    const line = (await this.input?.answer("", signal)) ?? "";
    const { approve, feedback } = fieldsOf(line) ?? {
      approve: line.trim().toLowerCase() === "y",
    };
    return approve === true
      ? { approved: true, always: false }
      : {
          approved: false,
          feedback: typeof feedback === "string" ? feedback : "",
        };
  }

  async allowed(): Promise<void> {}

  /** The next line answers: `{"choice": 1}`, maybe with a `text`, or `1`. */
  async choose(
    title: string,
    choices: string[],
    signal: AbortSignal,
  ): Promise<{ choice: number; text: string } | undefined> {
    this.emit("question", { text: clean(title), choices });
    const line = await this.input?.answer("", signal);
    const { choice, text } = fieldsOf(line ?? "") ?? { choice: line };
    const index = Number(choice) - 1;
    return choices[index] === undefined
      ? undefined
      : { choice: index, text: typeof text === "string" ? text : "" };
  }

  note(text: string): void {
    this.emit("note", { text: clean(text) });
  }

  problem(text: string): void {
    this.emit("problem", { text: clean(text) });
  }

  conversationOpened(messages: Message[]): void {
    this.emit("conversation_opened", { messages: messages.length });
  }

  workStarted(): void {}
  workEnded(): void {}

  workStopping(): void {
    this.emit("stopping", {});
  }

  /** Nothing is said when a reply fails, so until it ends, it has not worked. */
  replyStarted(): void {
    this.isOk = false;
  }

  replyText(chunk: string): void {
    this.emit("text", { text: chunk });
  }

  replyEnded(_usage: string, notice: string | undefined, reply: EndedReply) {
    const { text, stopReason, usage, verdict, conversation } = reply;
    this.isOk = notice === undefined && verdict?.status !== "failed";
    this.emit("result", {
      text,
      stop_reason: stopReason,
      notice,
      checks: verdict && { status: verdict.status, summary: verdict.summary },
      usage: {
        input_tokens: usage.inputTokens,
        output_tokens: usage.outputTokens,
        cache_read_tokens: usage.cacheReadTokens,
        cache_write_tokens: usage.cacheWriteTokens,
      },
      conversation,
    });
  }

  toolStarted(call: ToolUseBlock, helper?: Helper): void {
    this.emit("tool_started", {
      ...this.describe(call, helper),
      input: withoutSecrets(call.input),
    });
  }

  toolOutput(): void {}

  toolEnded(
    call: ToolUseBlock,
    { content, is_error }: ToolResultBlock,
    helper?: Helper,
  ): void {
    this.emit("tool_ended", {
      ...this.describe(call, helper),
      failed: Boolean(is_error),
      output: withoutSecrets(content),
    });
  }

  helperStarted({ id, name, task }: Helper): void {
    this.emit("helper_started", { helper: id, agent: name, task });
  }

  helperEnded({ id, name }: Helper, problem?: string): void {
    this.emit("helper_ended", { helper: id, agent: name, problem });
  }

  async close(): Promise<void> {
    this.finish();
    // The last message decides. A signal has its own exit code.
    if (!this.isOk) process.exitCode ||= 1;
    this.input?.close();
  }

  private finish(): void {
    if (this.isBusy) this.emit("done", { ok: this.isOk });
    this.isBusy = false;
  }

  private describe = ({ id, name }: ToolUseBlock, helper?: Helper) => ({
    id,
    tool: name,
    helper: helper?.id,
  });

  /** What is undefined is left out. */
  private emit(type: string, details: Record<string, unknown>): void {
    this.write(`${JSON.stringify({ type, ...details })}\n`);
  }
}
