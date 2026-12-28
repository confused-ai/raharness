import { realpath } from "node:fs/promises";
import { DECLINED } from "../agent/tool-calls";
import { withoutHarnessNotes } from "../agent/harness-note";
import { errorMessage } from "../errors";
import { hasSites } from "../permissions/sites";
import type { Toolbox } from "../tools";
import type { ToolContext } from "../tools/tool";
import type { ToolResultBlock, ToolUseBlock } from "../types";
import { shortHash, type Basis, type Read, type Repeat } from "./basis";
import { workspaceState } from "./workspace-state";

const HOUR_MS = 60 * 60_000;
/** Beyond this, looking at all files is quicker than reading some again. */
const MAX_READS = 300;

const outcomeOf = (content: string): string =>
  shortHash(withoutHarnessNotes(content));

/** Follows what an agent looks at and changes, to know when its result is outdated. */
export class TaskRecord {
  /** Files that it wrote, except with commands. */
  readonly artifacts = new Set<string>();
  private readonly reads: Read[] = [];
  private hasChanged = false;
  private wasOutside = false;
  private wasDeclined = false;

  constructor(private readonly tools: Toolbox) {}

  add({ name, input }: ToolUseBlock, result: ToolResultBlock): void {
    const { content, is_error: failed } = result;
    // Another time, the user may say yes.
    if (failed && content.startsWith(DECLINED)) this.wasDeclined = true;
    const tool = this.tools.find(name);
    if (!tool || (failed && content.startsWith("Not run: "))) return;
    const effect = this.tools.effect(name, input);
    if (effect.kind === "read-file" || effect.kind === "read-workspace")
      this.reads.push({ name, input, outcome: outcomeOf(content) });
    else if (!tool.readOnly) this.hasChanged = true;
    if (effect.kind === "write-file" && !failed)
      this.artifacts.add(effect.path);
    // Neither a file nor a command: a web page, a server or a plugin.
    const { localhost } = (input ?? {}) as { localhost?: unknown };
    if (
      tool.volatile &&
      (name !== "run_command" || localhost || hasSites(input))
    )
      this.wasOutside = true;
  }

  /** What is outside can change without a sign. */
  get maxAgeMs(): number {
    return this.wasOutside ? HOUR_MS : 24 * HOUR_MS;
  }

  /**
   * What the result depends on. For an agent that only read, that is what it
   * read. Otherwise it is all files, as they were when it was done.
   */
  async basis(): Promise<Basis | undefined> {
    if (this.wasDeclined) return undefined;
    if (!this.hasChanged && this.reads.length <= MAX_READS)
      return { kind: "reads", reads: this.reads };
    const state = await workspaceState(await realpath(process.cwd()));
    return state === undefined ? undefined : { kind: "workspace", state };
  }
}

/** Reads again what an agent has read, but nothing that the user must approve. */
export const readAgain =
  (tools: Toolbox, context: ToolContext): Repeat =>
  async ({ name, input }) => {
    try {
      if ((await tools.approvalReason(name, input)) !== undefined) return "";
      return outcomeOf(await tools.execute(name, input, context));
    } catch (error) {
      return outcomeOf(errorMessage(error));
    }
  };
