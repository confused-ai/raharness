import { inputHelp } from "./input-help";
import type {
  ApprovalContext,
  Tool,
  ToolContext,
  ToolDefinition,
  ToolEffect,
} from "./tool";

/**
 * Checks a name against a pattern in which `*` stands for any characters. Not a
 * glob: patterns can allow tools to run, so nothing else may have a meaning.
 */
export function matchesPattern(name: string, pattern: string): boolean {
  const parts = pattern.split("*").map((part) => RegExp.escape(part));
  return new RegExp(`^${parts.join(".*")}$`, "s").test(name);
}

/** Names that an error lists. More would only distract the model. */
const MAX_NAMES = 40;

type ToolboxOptions = {
  /** The tools that the model is told about now. Default: all. */
  shown?: () => Tool[];
  onCall?: (name: string) => void;
};

/** The tools that an agent can use. */
export class Toolbox {
  private readonly byName: Map<string, Tool>;
  private sent: ToolDefinition[] = [];

  constructor(
    readonly tools: Tool[],
    private readonly options: ToolboxOptions = {},
  ) {
    this.byName = new Map(tools.map((tool) => [tool.definition.name, tool]));
  }

  /** What a request says about the tools. The same list until it changes. */
  get definitions(): ToolDefinition[] {
    const now = (this.options.shown?.() ?? this.tools).map(
      ({ definition }) => definition,
    );
    const isSame =
      now.length === this.sent.length &&
      now.every((definition, index) => definition === this.sent[index]);
    if (!isSame) this.sent = now;
    return this.sent;
  }

  find(name: string): Tool | undefined {
    return this.byName.get(name);
  }

  /** Why a tool call needs the user's approval, or undefined if it does not. */
  async approvalReason(
    name: string,
    input: unknown,
    context?: ApprovalContext,
  ): Promise<string | undefined> {
    return this.byName.get(name)?.approvalReason(input, context);
  }

  /** What a call will touch. Nothing, if the call is invalid: then it will not run. */
  effect(name: string, input: unknown): ToolEffect {
    try {
      return this.byName.get(name)?.effect(input) ?? { kind: "none" };
    } catch {
      return { kind: "none" };
    }
  }

  /** How to call a tool, or which tools there are if it does not exist. */
  help(name: string): string {
    const tool = this.byName.get(name);
    if (tool) return inputHelp(tool.definition);
    const names = this.definitions.map((definition) => definition.name);
    if (names.length === 0) return "There are no tools.";
    const more = names.length - MAX_NAMES;
    return `Use one of these tools: ${names.slice(0, MAX_NAMES).join(", ")}${more > 0 ? ` and ${more} more` : ""}.`;
  }

  async execute(
    name: string,
    input: unknown,
    context: ToolContext,
  ): Promise<string> {
    const tool = this.byName.get(name);
    if (!tool) throw new Error(`Unknown tool: ${name}. ${this.help(name)}`);
    this.options.onCall?.(name);
    return tool.run(input, context);
  }
}
