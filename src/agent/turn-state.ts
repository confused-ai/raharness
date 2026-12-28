import { partsIn, type Parts } from "../tools/update-parts";
import { tasksIn, type Task } from "../tools/update-tasks";
import type { Message, ToolResultBlock, ToolUseBlock } from "../types";
import { skillIn, USE_SKILL } from "../skills/skill-note";
import { harnessNote } from "./harness-note";
import { withoutNotes } from "./notes";

const MAX_REQUEST_CHARS = 500;
const MAX_FILES = 20;
const MAX_FAILURE_CHARS = 300;

const CHANGES_FILE = new Set([
  "write_file",
  "edit_file",
  "create_document",
  "create_media",
]);

/** The end is worth more: the message of an error is usually there. */
const lastChars = (text: string, maxChars: number): string =>
  text.length > maxChars ? `…${text.slice(-maxChars).toWellFormed()}` : text;

const firstChars = (text: string, maxChars: number): string =>
  text.length > maxChars ? `${text.slice(0, maxChars).toWellFormed()}…` : text;

function textInput({ input }: ToolUseBlock, name: string): string | undefined {
  const value = (input as Record<string, unknown> | null)?.[name];
  return typeof value === "string" ? value : undefined;
}

/** Whether what `run_command` returned says that the command failed. */
export const saysFailed = (output: string): boolean =>
  /^(timed out|exit code: (?!0\b))/.test(output);

type FailedCommand = { output: string; isSolved: boolean };

/**
 * What the harness itself knows about a turn. Models lose track once their
 * older steps are no longer sent, and small ones cannot be relied on to write
 * all of this into a summary.
 */
export class TurnState {
  private request = "";
  private tasks: Task[] = [];
  private parts?: Parts;
  private readonly changedFiles = new Set<string>();
  /** Skills whose instructions the agent was given. */
  private readonly skills = new Set<string>();
  private failure?: { command: string; output: string };
  /** Every command that failed, by what was run. The latest is the last. */
  private readonly failed = new Map<string, FailedCommand>();
  private readonly openCalls = new Map<string, ToolUseBlock>();

  /** Takes the messages of a turn one after the other. */
  add({ content }: Message): void {
    if (typeof content === "string") {
      this.request = withoutNotes(content).trim();
      this.addSkill(content);
      return;
    }
    for (const block of content) {
      if (block.type === "tool_use") this.openCalls.set(block.id, block);
      else if (block.type === "tool_result") this.addResult(block);
    }
  }

  private addResult({ tool_use_id: id, content, is_error }: ToolResultBlock) {
    const call = this.openCalls.get(id);
    this.openCalls.delete(id);
    if (!call || is_error) return;
    if (call.name === USE_SKILL) this.addSkill(content);
    else if (call.name === "update_tasks")
      this.tasks = tasksIn(call.input) ?? this.tasks;
    else if (call.name === "update_parts")
      this.parts = partsIn(call.input) ?? this.parts;
    else if (call.name === "run_command")
      this.addCommand(textInput(call, "command") ?? "", content);
    else if (CHANGES_FILE.has(call.name)) {
      const path = textInput(call, "path") ?? "";
      // Moves a file that changes again to the end.
      this.changedFiles.delete(path);
      this.changedFiles.add(path);
    }
  }

  private addSkill(text: string): void {
    const name = skillIn(text);
    if (name) this.skills.add(name);
  }

  private addCommand(command: string, output: string): void {
    if (saysFailed(output)) {
      this.failure = { command, output: output.trimEnd() };
      this.failed.delete(command);
      this.failed.set(command, { output, isSolved: false });
    } else if (output.startsWith("exit code: 0")) {
      if (this.failure?.command === command) this.failure = undefined;
      const earlier = this.failed.get(command);
      if (earlier) earlier.isSolved = true;
    }
  }

  /** The changed files, the latest last. */
  get files(): string[] {
    return [...this.changedFiles];
  }

  /** The commands that failed, also those that worked later. */
  get failures(): (FailedCommand & { command: string })[] {
    return [...this.failed].map(([command, how]) => ({ command, ...how }));
  }

  /** The skills, tasks, changed files and last failure, as far as there are any. */
  describe(): string[] {
    const { files, failure, parts } = this;
    return [
      this.skills.size > 0 &&
        `Skills in use: ${[...this.skills].join(", ")}. Load one again with ${USE_SKILL} if its instructions are not shown any more.`,
      this.tasks.length > 0 &&
        `Tasks:\n${this.tasks.map(({ task, status }) => `- ${status}: ${task}`).join("\n")}`,
      parts &&
        `Parts of ${parts.file ?? "what is being made"}, by the numbers that the user knows them by:\n${parts.parts.map(({ name, status }, index) => `${index + 1}. ${name} (${status})`).join("\n")}`,
      files.length > 0 &&
        `Files changed in this turn: ${files.length > MAX_FILES ? `${files.length}, the latest are ` : ""}${files.slice(-MAX_FILES).join(", ")}`,
      failure &&
        `The last command that failed: ${firstChars(failure.command, MAX_FAILURE_CHARS)}\n${lastChars(failure.output, MAX_FAILURE_CHARS)}`,
    ].filter((part) => part !== false && part !== undefined);
  }

  /** The most important comes first, for the case that not all of it fits. */
  note(maxChars: number): string {
    const parts = [
      "Older steps are not shown in full any more. This still counts:",
      `The user's request: ${firstChars(this.request, MAX_REQUEST_CHARS)}`,
      ...this.describe(),
    ];
    return harnessNote(firstChars(parts.join("\n"), maxChars));
  }
}
