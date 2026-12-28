import { printable, withoutControls } from "../printable";
import { formatApprovalPrompt } from "./approval";
import { helpText, type Command } from "./commands";
import { UserInput } from "./input";
import { MODES, NOBODY } from "./permissions";
import {
  describeStatus,
  type Approval,
  type ApprovalRequest,
  type Controls,
  type Helper,
  type Status,
  type UserText,
  type View,
} from "./view";

const print = (text: string): void => void process.stdout.write(text);

/** Plain lines of text, for pipes, scripts and simple terminals. */
export class PlainView implements View {
  private input: UserInput | undefined;
  private repliedText = false;

  private isWaiting = false;

  constructor(private readonly controls: Controls) {}

  commandsChanged(): void {}

  open(_commands: Command[], status: () => Status): void {
    this.input = new UserInput(
      process.stdin,
      process.stdout,
      this.controls.interrupt,
    );
    print(
      "Hi there! I'm Raharness Orchestrator. Enter /help for commands, /exit to quit. Ctrl-C stops a reply.\n",
    );
    const { label, description } = MODES[status().mode];
    print(
      `${describeStatus(status())}\n${label} mode: ${description}. Change it with /mode.\n`,
    );
  }

  async message(signal?: AbortSignal): Promise<UserText | undefined> {
    this.isWaiting = true;
    const text = await this.input?.message("You: ", signal);
    this.isWaiting = false;
    return text === undefined ? undefined : { text, attachments: [] };
  }

  /** The lines of a script are answered one after the other. */
  sentMeanwhile(): undefined {
    return undefined;
  }

  /** Only a line that arrives after the question is shown can answer it. */
  async approve(
    { call, reason, helper }: ApprovalRequest,
    signal: AbortSignal,
  ): Promise<Approval> {
    const asker = helper ? `\nAsked for by: ${helper.name} agent` : "";
    const prompt = formatApprovalPrompt(call, reason + asker);
    const answer = await this.input?.answer(prompt, signal);
    return answer?.trim().toLowerCase() === "y"
      ? { approved: true, always: false }
      : {
          approved: false,
          feedback: "",
          ...(answer === undefined && { by: NOBODY }),
        };
  }

  async allowed(): Promise<void> {}

  async choose(
    title: string,
    choices: string[],
    signal: AbortSignal,
  ): Promise<{ choice: number; text: string } | undefined> {
    const list = choices.map((choice, index) => `${index + 1}. ${choice}`);
    const answer = await this.input?.answer(
      `\n${title}\n${list.join("\n")}\nNumber: `,
      signal,
    );
    const choice = Number(answer?.trim()) - 1;
    return choices[choice] === undefined ? undefined : { choice, text: "" };
  }

  note(text: string): void {
    print(`${withoutControls(text)}\n`);
  }

  problem(text: string): void {
    console.error(withoutControls(text));
  }

  conversationOpened(): void {}
  workStarted(): void {}
  workEnded(): void {}

  workStopping(): void {
    print("\n[Stopping. Press Ctrl-C again to quit.]\n");
  }

  replyStarted(): void {
    this.repliedText = false;
    print("Assistant: ");
  }

  replyText(chunk: string): void {
    this.repliedText = true;
    print(withoutControls(chunk));
  }

  replyEnded(usage: string, notice?: string): void {
    if (!this.repliedText) print("(no text response)");
    if (notice) print(`\n[${notice}]`);
    print(`\n[${usage}]\n`);
  }

  toolStarted(): void {}
  toolOutput(): void {}
  toolEnded(): void {}

  helperStarted({ name, task }: Helper): void {
    print(`\n[${name} agent started: ${printable(task)}]\n`);
  }

  helperEnded({ name }: Helper): void {
    print(`\n[${name} agent finished]\n`);
  }

  async close(): Promise<void> {
    // What the terminal shows next must not follow "You: ".
    if (this.isWaiting && process.stdout.isTTY) print("\n");
    this.input?.close();
  }
}
