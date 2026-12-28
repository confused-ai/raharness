import { mapWithLimit } from "../concurrency";
import { errorMessage } from "../errors";
import type { Knowledge } from "../knowledge/knowledge";
import { reusedAnswer } from "../knowledge/reuse-note";
import { reusableCall } from "../knowledge/tool-reuse";
import { logEvent } from "../logger";
import { profileOf } from "../model/profile";
import { hideSecrets } from "../secrets";
import type { Toolbox } from "../tools";
import type { KnownFiles } from "../tools/known-files";
import { limitOutput } from "../tools/output";
import type { AgentAnswer, RunAgent, ToolContext } from "../tools/tool";
import type {
  Attachment,
  HarnessConfig,
  ToolApproval,
  ToolResultBlock,
  ToolUseBlock,
} from "../types";
import { isClearedText } from "./compaction";
import { harnessNote, withoutHarnessNotes } from "./harness-note";
import type { FolderInstructions } from "./instructions";
import { QuestionOrder, type Place } from "./question-order";
import { findConflicts, needsSuccess } from "./tool-conflicts";
import type { TurnFiles } from "./turn-files";

export type ToolCallOptions = {
  tools: Toolbox;
  requestId: string;
  /** Why a call may not run, or undefined if it may. Asked before the user is. */
  blockTool?: (call: ToolUseBlock) => Promise<string | undefined>;
  /** Why the user wants to be asked about a call that could run without that. */
  askAbout?: (call: ToolUseBlock) => Promise<string | undefined>;
  approveTool?: ToolApproval;
  /** What the model gets to see instead of a result, if it is not all of that. */
  changeResult?: (
    call: ToolUseBlock,
    result: ToolResultBlock,
  ) => Promise<{ content: string; note: string } | undefined>;
  onToolStart?: (call: ToolUseBlock) => void;
  /** The latest lines of a call that is still running. */
  onToolOutput?: (call: ToolUseBlock, latest: string[]) => void;
  onToolEnd?: (call: ToolUseBlock, result: ToolResultBlock) => void;
  /** An image that a call opened for the agent. */
  onImage?: (call: ToolUseBlock, image: Attachment) => void;
  runAgent?: RunAgent;
  /** Which files the model has read. */
  files?: KnownFiles;
  /** Gives the agent what subfolders say about work in them. */
  folderInstructions?: FolderInstructions;
  /** Keeps what the files were before the first change. */
  turnFiles?: Pick<TurnFiles, "beforeTool">;
  /** What agents found out before. Without it, every call runs. */
  knowledge?: Knowledge;
  signal?: AbortSignal;
};

export const DECLINED = "User declined this tool call.";
const STOPPED = "Not run: the user stopped the reply.";

/** The model learns from this result why its call did not run. */
export function failedCall(
  call: ToolUseBlock,
  content: string,
): ToolResultBlock {
  return { type: "tool_result", tool_use_id: call.id, is_error: true, content };
}

/** Tells the model what is wrong with a call that it did not write correctly. */
function explainProblem(
  { name, problem }: ToolUseBlock,
  tools: Toolbox,
): string {
  const isLong = problem?.includes("in the middle of")
    ? " If the text is long, send it in several smaller calls."
    : "";
  return `Not run: the input is not valid JSON: ${problem}. Send the call again with complete, valid JSON.${isLong}\n${tools.help(name)}`;
}

/** Finds an input in which the model copied the mark for a text that was removed. */
function copiedMark({ input }: ToolUseBlock): string | undefined {
  const field = Object.entries(input ?? {}).find(
    ([, value]) => typeof value === "string" && isClearedText(value),
  );
  return (
    field &&
    `Not run: the input "${field[0]}" is only a mark for text that was removed from this conversation. Send the full text. If you do not have it any more, read it again first.`
  );
}

/** What a tool may take in time and in room, and how old a known result may be. */
type Limits = Pick<ToolContext, "timeoutMs" | "maxOutputChars"> & {
  maxReuseMs: number;
};

type RunOptions = ToolCallOptions & { place: Place };

/** Takes a result that is known already, or else asks the user and runs the call. */
async function answerCall(
  call: ToolUseBlock,
  { maxReuseMs, ...limits }: Limits,
  options: RunOptions,
): Promise<AgentAnswer> {
  const { tools, approveTool, runAgent, knowledge, files, signal, requestId } =
    options;
  const { name, input } = call;
  const tool = tools.find(name);
  const showLatest = (latest: string[]): void =>
    options.onToolOutput?.(call, latest);
  const asker = {
    requestId,
    signal,
    onWait: () => showLatest(["Already running. Waiting for that result."]),
  };
  const reusable =
    knowledge && tool && maxReuseMs > 0
      ? await reusableCall(tool, input, {
          maxAgeMs: maxReuseMs,
          maxOutputChars: limits.maxOutputChars,
        })
      : undefined;
  // Nobody has to approve what does not run.
  const known = reusable && (await knowledge?.find(reusable.question, asker));
  if (known) return reusedAnswer(known);

  const reason =
    (await tools.approvalReason(name, input, { files })) ??
    (await options.askAbout?.(call));
  if (reason !== undefined) await options.place.turn;
  const asked = reason === undefined || approveTool?.(call, reason);
  options.place.pass();
  const answer = await asked;
  if (answer !== true)
    throw new Error(answer ? `${DECLINED} They said: ${answer}` : DECLINED);
  await options.turnFiles?.beforeTool(tools.effect(name, input));
  // Keeping a version of a large folder can take a moment.
  if (signal?.aborted) throw new Error(STOPPED);

  let note: string | undefined;
  const run = async (): Promise<string> => {
    try {
      return await tools.execute(name, input, {
        ...limits,
        signal,
        runAgent,
        files,
        onOutput: showLatest,
        attach: (image) => options.onImage?.(call, image),
        addNote: (text) => (note = text),
      });
    } finally {
      // What may be used again changes nothing.
      if (tool?.group && !tool.readOnly && !reusable)
        await knowledge?.forgetGroup(tool.group, asker);
    }
  };
  if (!knowledge || !reusable) return { text: await run(), note };
  return reusedAnswer(
    await knowledge.run(
      reusable.question,
      () => reusable.outcomeOf(run),
      asker,
    ),
  );
}

async function execute(
  call: ToolUseBlock,
  limits: Limits,
  options: RunOptions,
): Promise<{ result: ToolResultBlock; note?: string }> {
  const { tools, blockTool } = options;
  const failed = (why: string) => ({ result: failedCall(call, why) });
  // Nobody is asked about a call that cannot run.
  if (call.problem !== undefined) return failed(explainProblem(call, tools));
  try {
    const blocked = copiedMark(call) ?? (await blockTool?.(call));
    if (blocked !== undefined) return failed(blocked);
    const { text: content, note } = await answerCall(call, limits, options);
    return {
      result: { type: "tool_result", tool_use_id: call.id, content },
      note,
    };
  } catch (error) {
    return failed(errorMessage(error));
  }
}

async function executeAndLog(
  call: ToolUseBlock,
  limits: Limits,
  options: RunOptions,
): Promise<ToolResultBlock> {
  const { requestId } = options;
  const details = { tool: call.name, tool_call_id: call.id };
  const startedAt = Date.now();
  logEvent("info", "tool.started", requestId, details);
  const { result: given, note } = await execute(call, limits, options);
  const changed = await options.changeResult?.(call, given);
  const output = withoutHarnessNotes(
    changed
      ? limitOutput(hideSecrets(changed.content), limits.maxOutputChars)
      : given.content,
  );
  // A call that did not work can have an input without a path.
  const instructions = given.is_error
    ? undefined
    : await options.folderInstructions?.noteFor(
        options.tools.effect(call.name, call.input),
      );
  const notes = [note, changed?.note, instructions].filter(
    (text) => text !== undefined,
  );
  const result: ToolResultBlock = {
    ...given,
    content:
      notes.length > 0
        ? `${output}\n\n${harnessNote(notes.join("\n\n"))}`
        : output,
  };
  logEvent(result.is_error ? "warn" : "info", "tool.finished", requestId, {
    ...details,
    duration_ms: Date.now() - startedAt,
    output_chars: result.content.length,
    failed: Boolean(result.is_error),
    timed_out: result.content.startsWith("timed out after"),
    reused: note !== undefined,
  });
  return result;
}

/**
 * Runs the calls of one step side by side. Calls that conflict run one after
 * another, in the order of the model. Returns one result for each call.
 */
export async function runToolCalls(
  calls: ToolUseBlock[],
  config: HarnessConfig,
  options: ToolCallOptions,
): Promise<ToolResultBlock[]> {
  const { maxToolCallsPerStep, maxToolConcurrency } = config;
  const limits: Limits = {
    timeoutMs: config.toolTimeoutMs,
    maxOutputChars: profileOf(config).toolOutputChars,
    maxReuseMs: config.reuseMinutes * 60_000,
  };
  const effects = calls
    .slice(0, maxToolCallsPerStep)
    .map(({ name, input }) => options.tools.effect(name, input));
  const waitsFor = await findConflicts(effects);
  const questions = new QuestionOrder();
  const runCall = async (
    call: ToolUseBlock,
    index: number,
    afterFailure: boolean,
  ): Promise<ToolResultBlock> => {
    if (index >= maxToolCallsPerStep)
      return failedCall(
        call,
        // Told of a limit alone, a model may think that it has no calls left.
        `Not run: only the first ${maxToolCallsPerStep} calls of a step are run. Nothing is wrong with this call: send it again now.`,
      );
    // Not every tool looks at the signal before it changes something.
    if (options.signal?.aborted) return failedCall(call, STOPPED);
    if (afterFailure)
      return failedCall(
        call,
        "Not run: an earlier call in the same step, which this one may depend on, failed or was declined. Look at its result first.",
      );
    const place = questions.join();
    try {
      return await executeAndLog(call, limits, { ...options, place });
    } finally {
      place.pass();
    }
  };
  const results: Promise<ToolResultBlock>[] = [];
  const runInTurn = async (
    call: ToolUseBlock,
    index: number,
  ): Promise<ToolResultBlock> => {
    // Calls start in order, so the earlier ones are running or done by now.
    const failures = await Promise.all(
      (waitsFor[index] ?? []).map(
        async (earlier) =>
          (await results[earlier]).is_error &&
          needsSuccess(effects[index], effects[earlier]),
      ),
    );
    options.onToolStart?.(call);
    const result = await runCall(call, index, failures.includes(true));
    options.onToolEnd?.(call, result);
    return result;
  };
  return mapWithLimit(
    calls,
    maxToolConcurrency,
    (call, index) => (results[index] = runInTurn(call, index)),
  );
}
