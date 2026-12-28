import type { Permission } from "../schedule/schedules";
import type { ToolResultBlock, ToolUseBlock } from "../types";
import { sitesOf } from "../permissions/sites";
import { printable, showHidden } from "../printable";
import { approvalScope, type ApprovalScope } from "./approval";
import type { Command } from "./commands";
import { NOBODY } from "./permissions";
import type {
  Approval,
  ApprovalRequest,
  EndedReply,
  Helper,
  UserText,
  View,
} from "./view";

export const GOAL_MISSED = "The goal was not reached.";

/** Such as "the tool notion_search". */
export type Refused = Partial<Permission> & Pick<Permission, "label">;

/** Whoever allows it later does not see the call, so a command is shown in full. */
function describeCall(
  call: ToolUseBlock,
  scope: ApprovalScope | undefined,
): string {
  if (call.name !== "run_command")
    return scope?.label ?? `the tool ${printable(call.name)}`;
  const { command, localhost } = call.input as Record<string, unknown>;
  const sites = sitesOf(call.input).map((site) => printable(site));
  const access = [
    localhost && "servers on this computer",
    sites.length > 0 && sites.join(", "),
  ].filter(Boolean);
  return `the command ${showHidden(JSON.stringify(command))}${access.length > 0 ? ` (with access to ${access.join(" and ")})` : ""}`;
}

/** For one task that nobody watches: it is the only message, and nobody answers questions. */
export abstract class UnattendedView implements View {
  /** The answer, if there is one. */
  reply: string | undefined;
  isOk = false;
  readonly problems: string[] = [];
  readonly refused: Refused[] = [];

  /** `refusal` is what the agent is told about a call that needs approval. */
  protected constructor(private readonly refusal: string) {}

  abstract message(): Promise<UserText | undefined>;

  /** The task did not work, whatever the answer says. */
  fail(reason: string): void {
    this.problem(reason);
    this.isOk = false;
  }

  async approve({ call, scope }: ApprovalRequest): Promise<Approval> {
    const allowable = scope ? approvalScope(call) : undefined;
    const label = describeCall(call, allowable);
    const refused = { key: allowable?.key, label };
    if (!this.refused.some((each) => each.label === label))
      this.refused.push(refused);
    return { approved: false, feedback: this.refusal, by: NOBODY };
  }

  async choose(): Promise<undefined> {
    return undefined;
  }

  problem(text: string): void {
    this.problems.push(text.trim());
  }

  replyEnded(
    _usage: string,
    notice: string | undefined,
    { text, verdict }: EndedReply,
  ): void {
    this.reply = text;
    if (notice) this.problem(notice);
    this.isOk = notice === undefined && verdict?.status !== "failed";
  }

  open(_commands: Command[]): void {}
  commandsChanged(): void {}
  sentMeanwhile(): undefined {
    return undefined;
  }
  async allowed(): Promise<void> {}
  note(_text: string): void {}
  conversationOpened(): void {}
  workStarted(): void {}
  workStopping(): void {}
  workEnded(): void {}
  replyStarted(): void {}
  replyText(): void {}
  toolStarted(_call: ToolUseBlock): void {}
  toolOutput(): void {}
  toolEnded(_call: ToolUseBlock, _result: ToolResultBlock): void {}
  helperStarted(_helper: Helper): void {}
  helperEnded(): void {}
  async close(): Promise<void> {}
}
