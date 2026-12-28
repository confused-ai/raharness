import { logEvent } from "../logger";
import { userRulesFile } from "../paths";
import type { OutsideText } from "../permissions/outside";
import {
  DECISIONS,
  describeRule,
  Rules,
  type FoundRule,
} from "../permissions/rules";
import { printable } from "../printable";
import type { ToolApproval, ToolUseBlock } from "../types";
import { approvalScope, oneAtATime } from "./approval";
import type { Choice } from "./commands";
import { alwaysAsks, type Judge } from "./judge";
import type { Helper, View } from "./view";

export type Mode = "manual" | "plan" | "edits" | "auto";

type ModeInfo = { label: string; description: string };

/** In the order of Shift+Tab. */
export const MODES: Record<Mode, ModeInfo> = {
  manual: {
    label: "Manual",
    description: "asks you before changes, commands and web pages",
  },
  plan: {
    label: "Plan",
    description: "shows you a plan before it changes any files",
  },
  edits: {
    label: "Accept edits",
    description: "changes files here without asking; asks for the rest",
  },
  auto: {
    label: "Auto",
    description: "runs what the model checks as low-risk; asks for the rest",
  },
};
const MODE_NAMES = Object.keys(MODES) as Mode[];

const NOT_IN_PLAN_MODE =
  "plan mode is on, so nothing may be changed yet. Finish exploring and present the plan.";

const COULD_BE_STEERED =
  "This conversation contains text from outside, such as a web page, so auto mode leaves it to you.";

const NO_RULES = `There are no rules. They can be in ${userRulesFile()}, for example:
{
  "deny": [{ "tool": "write_file", "path": "migrations/**" }],
  "ask": [{ "tool": "run_command", "starts": ["git", "commit"] }],
  "allow": [{ "tool": "run_command", "starts": ["bun", "test"] }]
}
A project can have "deny" and "ask" in .agents/permissions.json.`;

/** A project's rules can come from someone else, so they are cut and cleaned. */
const MAX_RULE_CHARS = 700;

/** Not for a plan, although their approval is not that of a file change. */
const AFTER_PLAN = new Set([
  "remember",
  "forget",
  "schedule_task",
  "create_media",
]);

type Verdict = {
  answer: "allow" | "ask" | "judge" | "decline";
  /** What decided, for the log. */
  by: string;
  /** Why the user is asked, if the call alone does not say so. */
  why?: string;
  /** An answer cannot stand for later calls. */
  everyTime?: boolean;
};

/** What decided if a call needs approval and no user is there. */
export const NOBODY = "nobody";

/** One decision, for whoever keeps a record of them. */
export type DecidedCall = Caller & {
  call: ToolUseBlock;
  allowed: boolean;
  by: string;
};

/** Which agent makes the call, for the log. */
type Caller = { agent: string; requestId: string };

export type ApprovalContext = Caller & {
  view: View;
  signal: AbortSignal;
  helper?: Helper;
  /** Whether the agent may be following text from outside. */
  outside: OutsideText;
  /** Decides in auto mode whether a call can run without asking. */
  judge: Judge;
};

const inWords = ({ rule, source }: FoundRule): string =>
  printable(
    `${source} (${describeRule(rule)})${rule.why ? `: ${rule.why}` : "."}`,
    MAX_RULE_CHARS,
  );

/** Which tool calls run without asking. Every session starts in manual mode. */
export class Permissions {
  mode: Mode = "manual";
  /** What the user allowed until the harness ends; see `approvalScope`. */
  private readonly allowed: Set<string>;
  /** Calls that a plugin wants the user to decide about, and why. */
  private readonly questions = new WeakMap<ToolUseBlock, string>();
  /** For every question to the user: only one is open at a time. */
  readonly inTurn = oneAtATime();
  /** Keeps what is decided, for /decisions. */
  record: (decision: DecidedCall) => void = () => undefined;

  /** `allowed` has the keys of what the user allowed before. */
  constructor(
    private readonly rules = new Rules(),
    allowed: string[] = [],
  ) {
    this.allowed = new Set(allowed);
    if (this.allowed.has("files")) this.mode = "edits";
  }

  nextMode(): void {
    const next = MODE_NAMES.indexOf(this.mode) + 1;
    this.mode = MODE_NAMES[next % MODE_NAMES.length];
  }

  choices(): Choice[] {
    return MODE_NAMES.map((value) => ({
      value,
      description: `${MODES[value].description}${value === this.mode ? " (current)" : ""}`,
    }));
  }

  /** Runs /mode and /permissions. Returns undefined for other input. */
  command(input: string): string | undefined {
    const [name, argument, ...rest] = input.toLowerCase().split(/\s+/);
    if (name === "/permissions" && !argument) return this.describe();
    if (name !== "/mode" || rest.length > 0) return undefined;
    if (argument) {
      const mode = MODE_NAMES.find((each) => each === argument);
      if (!mode)
        return `There is no mode '${argument}'. Use one of: ${MODE_NAMES.join(", ")}.`;
      this.mode = mode;
    }
    const { label, description } = MODES[this.mode];
    return `${label} mode: ${description}.`;
  }

  /** Says which rule forbids a call, if one does. Asked before anything else. */
  async denial(
    call: ToolUseBlock,
    caller: Caller,
  ): Promise<string | undefined> {
    const found = await this.rules.find("deny", call);
    if (!found) return undefined;
    this.decided(call, caller, false, `rule: ${describeRule(found.rule)}`);
    return `Not run: forbidden by ${inWords(found)}\nDo not try to get the same in another way. If the task cannot be done without it, say so.`;
  }

  /**
   * Notes one decision. The log gets no input of the call, as that can be private
   * and the log is what a user would send to others.
   */
  decided(
    call: ToolUseBlock,
    { agent, requestId }: Caller,
    allowed: boolean,
    by: string,
  ): void {
    const details = { tool: call.name, call: call.id, agent, allowed, by };
    logEvent("info", "permission.decided", requestId, details);
    this.record({ call, agent, requestId, allowed, by });
  }

  /** From now on the user has to decide about this call, whatever allows it. */
  mustAsk(call: ToolUseBlock, why: string): void {
    this.questions.set(call, why);
  }

  /** Why the user has to be asked about a call, by a rule or for a plugin. */
  async askAbout(call: ToolUseBlock): Promise<string | undefined> {
    const found = await this.rules.find("ask", call);
    const reasons = [
      found && `Asked because of ${inWords(found)}`,
      this.questions.get(call),
    ].filter((reason) => reason !== undefined);
    return reasons.length > 0 ? reasons.join(" ") : undefined;
  }

  /** Answers for one agent whether its calls may run. */
  approver(context: ApprovalContext): ToolApproval {
    const { view, signal, helper, judge, outside } = context;
    return async (call, reason) => {
      let { answer, by, why } = await this.verdict(call, outside);
      if (answer === "judge") {
        answer = (await judge(call, reason)) ? "allow" : "ask";
        by = "judge";
      }
      if (answer === "ask") {
        const full = !why || reason === why ? reason : `${reason} ${why}`;
        return this.inTurn(() => this.ask(call, full, context));
      }
      if (signal.aborted) return false;
      this.decided(call, context, answer === "allow", by);
      if (answer === "decline") return NOT_IN_PLAN_MODE;
      await view.allowed(call, helper);
      return !signal.aborted;
    };
  }

  private describe(): string {
    const { label, description } = MODES[this.mode];
    const lines = DECISIONS.flatMap((decision) =>
      this.rules.sets.flatMap(({ source, [decision]: rules }) =>
        rules.map(
          (rule) =>
            `  ${decision.padEnd(5)} ${printable(describeRule(rule), MAX_RULE_CHARS)} (${source})`,
        ),
      ),
    );
    return [
      `${label} mode: ${description}.`,
      lines.length > 0
        ? `Rules, in the order in which they are checked. They are read when the harness starts:\n${lines.join("\n")}`
        : NO_RULES,
    ].join("\n");
  }

  private async verdict(
    call: ToolUseBlock,
    outside: OutsideText,
  ): Promise<Verdict> {
    const scope = approvalScope(call);
    const changesFiles = scope?.key === "files";
    const by = `${this.mode} mode`;
    // No rule is meant to let an agent change files while it only plans.
    if (this.mode === "plan" && (changesFiles || AFTER_PLAN.has(call.name)))
      return { answer: "decline", by };
    const why = await this.askAbout(call);
    if (why)
      return { answer: "ask", by: "rule or plugin", why, everyTime: true };
    const allowing = await this.rules.find("allow", call);
    if (allowing)
      return { answer: "allow", by: `rule: ${describeRule(allowing.rule)}` };
    if (changesFiles)
      return { answer: this.mode === "manual" ? "ask" : "allow", by };
    if (scope && this.allowed.has(scope.key))
      return { answer: "allow", by: "earlier answer" };
    if (this.mode !== "auto" || alwaysAsks(call)) return { answer: "ask", by };
    return outside.couldSteer(call)
      ? { answer: "ask", by, why: COULD_BE_STEERED }
      : { answer: "judge", by };
  }

  private async ask(
    call: ToolUseBlock,
    reason: string,
    context: ApprovalContext,
  ): Promise<boolean | string> {
    const { view, signal, helper, outside } = context;
    // An answer to an earlier question, or a new mode, may have settled this.
    const {
      answer: settled,
      by,
      everyTime,
    } = await this.verdict(call, outside);
    if (signal.aborted) return false;
    if (settled === "decline" || settled === "allow")
      this.decided(call, context, settled === "allow", by);
    if (settled === "decline") return NOT_IN_PLAN_MODE;
    if (settled === "allow") {
      await view.allowed(call, helper);
      return !signal.aborted;
    }
    const scope = everyTime ? undefined : approvalScope(call);
    const answer = await view.approve(
      { call, reason, helper, scope: scope?.label },
      signal,
    );
    if (signal.aborted) return false;
    const decider = answer.approved ? "user" : (answer.by ?? "user");
    this.decided(call, context, answer.approved, decider);
    if (!answer.approved) return answer.feedback || false;
    if (answer.always && scope) {
      if (scope.key === "files") this.mode = "edits";
      else this.allowed.add(scope.key);
    }
    return true;
  }
}
