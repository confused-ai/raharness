import { hasContextNote } from "../plugins/context-note";
import { hasOutsideText } from "../schedule/run-note";
import type { Message, ToolUseBlock } from "../types";
import { hasSites } from "./sites";

/** Whether anyone may have written what the call returns, also for the agent to read. */
function returnsOutsideText({ name, input }: ToolUseBlock): boolean {
  if (name === "run_command")
    return (
      Boolean((input as { localhost?: unknown } | null)?.localhost) ||
      hasSites(input)
    );
  // Tools of MCP servers and plugins are named server__tool, built-in ones never.
  return (
    ["fetch_url", "web_search", "use_browser"].includes(name) ||
    name.includes("__")
  );
}

/** Calls that reach nobody. The calls of helpers are checked themselves. */
const staysHere = ({ name, input }: ToolUseBlock): boolean =>
  name === "delegate" || (name === "run_command" && !hasSites(input));

/**
 * Whether text from outside has come into a conversation. From then on the agent
 * may be following someone else, so what it sends is no longer left to a model
 * to judge.
 */
export class OutsideText {
  private seen: boolean;

  /** `note` is what comes with the next message. */
  constructor(earlier: Message[] = [], note = "") {
    this.seen =
      hasOutsideText(note) ||
      earlier.some(({ role, content }) =>
        typeof content === "string"
          ? role === "user" &&
            (hasOutsideText(content) || hasContextNote(content))
          : role === "assistant" &&
            content.some(
              (block) =>
                block.type === "tool_use" &&
                // Nobody knows any more what the helper has read.
                (block.name === "delegate" || returnsOutsideText(block)),
            ),
      );
  }

  get isThere(): boolean {
    return this.seen;
  }

  /** Call this with every call that has a result, also of helpers. */
  add(call: ToolUseBlock): void {
    this.seen ||= returnsOutsideText(call);
  }

  /**
   * Text came that anyone may have written: a plugin added it, or it is the
   * answer of an agent that may have been outside.
   */
  addUnknown(): void {
    this.seen = true;
  }

  couldSteer(call: ToolUseBlock): boolean {
    return this.seen && !staysHere(call);
  }
}
