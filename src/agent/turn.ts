import { GENERAL_AGENT } from "../agents/built-in";
import { errorMessage } from "../errors";
import { logEvent } from "../logger";
import { requestModel, type Thinking } from "../model/client";
import { ModelError } from "../model/errors";
import { learnProfile, profileOf, windowNotice } from "../model/profile";
import { Toolbox, builtInTools } from "../tools";
import { KnownFiles } from "../tools/known-files";
import {
  responseText,
  type AssistantBlock,
  type Attachment,
  type Conversation,
  type Glimpse,
  type HarnessConfig,
  type Message,
  type ModelResponse,
  type ToolResultBlock,
  type ToolUseBlock,
  type UserMessage,
} from "../types";
import type { RunAgent } from "../tools/tool";
import { addUsage, usageSince } from "../usage";
import {
  historyLimits,
  learnOverflow,
  learnTokenSize,
  promptChars,
  type HistoryLimits,
} from "./budget";
import { harnessNote } from "./harness-note";
import { askForReport, ownReport, type EarlyStop } from "./ending";
import {
  buildContext,
  historySize,
  startsTurn,
  summaryCutoff,
  withoutToolImages,
} from "./history";
import { FolderInstructions } from "./instructions";
import { isSizeGuessed } from "./message-size";
import { buildSystemPrompt } from "./prompt";
import { Progress, type NoProgress } from "./progress";
import { Spending } from "./spending";
import { summarize } from "./summarize";
import { failedCall, runToolCalls, type ToolCallOptions } from "./tool-calls";
import { Repairs, type Verdict, type Verification } from "./verify";

/** Records a step while its tools run, so that a crash cannot hide what they did. */
export type StepJournal = {
  /** `conversation` ends with the reply whose calls are about to run. */
  stepStarted: (conversation: Conversation) => void;
  toolFinished: (result: ToolResultBlock) => void;
};

export type TurnOptions = Pick<
  ToolCallOptions,
  | "blockTool"
  | "askAbout"
  | "approveTool"
  | "changeResult"
  | "onToolStart"
  | "onToolOutput"
  | "onToolEnd"
  | "files"
  | "turnFiles"
  | "knowledge"
  | "signal"
> & {
  /** Files that belong to the message. */
  attachments?: Attachment[];
  /** What the agent is told. Default: the general agent's instructions. */
  instructions?: string;
  /** Default: the built-in tools. */
  tools?: Toolbox;
  /** Facts from earlier conversations. */
  memory?: string;
  /** Pass the same one to agents that work on the same message. Default: a new one. */
  spending?: Spending;
  /**
   * Asked between two steps for what the user wrote meanwhile, so that the
   * agent hears of it at once. Gets the conversation so far.
   */
  nextMessage?: (soFar: Message[]) => UserMessage | undefined;
  onText?: (text: string) => void;
  onGlimpse?: (glimpse: Glimpse) => void;
  /** Called when the conversation can be saved: after each step and each summary. */
  onSave?: (conversation: Conversation) => void;
  /** Called when a summary took the place of that many messages. */
  onSummarized?: (messages: number) => void;
  journal?: StepJournal;
  /** Checks the work when the agent says that it is done. */
  verification?: Pick<Verification, "verify">;
  onNotice?: (notice: string) => void;
  /** Called with every request in which a setting has no effect. */
  onWarning?: (warning: string) => void;
  /** Starts other agents. Without it, the `delegate` tool fails. */
  runAgent?: RunAgent;
  requestId?: string;
};

export type AgentTurn = {
  conversation: Conversation;
  text: string;
  /** The model's reason, or why the harness ended the turn. */
  stopReason: string;
  /** What the checks of the project say. Undefined if nothing was to check. */
  verdict?: Verdict;
};

/** A turn that failed after some steps completed. `conversation` is safe to continue from. */
export class IncompleteTurnError extends Error {
  constructor(
    cause: unknown,
    readonly conversation: Conversation,
  ) {
    super(errorMessage(cause), { cause });
    this.name = "IncompleteTurnError";
  }
}

type StepOptions = TurnOptions & {
  system: string;
  tools: Toolbox;
  spending: Spending;
  progress: Progress;
  requestId: string;
  thinking: Thinking;
};

/** How often in a row the model may go on after a reply that was too long. */
const MAX_CONTINUATIONS = 2;

/** How often a request is made shorter if the provider says it is too long. */
const MAX_OVERFLOWS = 3;

/** How much of the longest tool result the instructions of subfolders may take. */
const FOLDER_INSTRUCTIONS_SHARE = 0.5;

// Not as a plain text, which would count as a message from the user.
const noteToModel = (text: string): Message => ({
  role: "user",
  content: [{ type: "text", text: harnessNote(text) }],
});

const THOUGHTS_END: AssistantBlock = {
  type: "text",
  text: "(The output limit cut off my thoughts here.)",
};

const CONTINUE_THOUGHTS = noteToModel(
  "Your thoughts reached the output limit before you answered or used a tool. Do not start over. Decide with what you have, and do the next step now.",
);

const STOPPED_SILENTLY: AssistantBlock = {
  type: "text",
  text: "(I stopped here without an answer or a tool call.)",
};

const CONTINUE_SILENT = noteToModel(
  "Your last reply had no text and no tool call, so nothing was done and the user has seen nothing. If work is left, do its next step now with a tool. If all is done, tell the user the result.",
);

const CONTINUE = noteToModel(
  "Your reply reached the output limit and was cut off. The user has seen it up to there. Go on from exactly there and repeat nothing. If there is work to do, do it with the tools now, a long file in several smaller steps.",
);

const limitsFor = (
  config: HarnessConfig,
  { system, tools }: StepOptions,
): HistoryLimits =>
  historyLimits(config, promptChars(system, tools.definitions));

/** Sends as much of the conversation as fits the limits. */
async function askModel(
  conversation: Conversation,
  config: HarnessConfig,
  options: StepOptions,
): Promise<ModelResponse> {
  const { system, tools, spending, onText, onWarning, signal, requestId } =
    options;
  const { thinking } = options;
  const context = buildContext(conversation, limitsFor(config, options));
  const { droppedTurns, droppedSteps, clearedToolResults } = context;
  options.progress.showsWithout(droppedSteps + clearedToolResults);
  if (droppedTurns + droppedSteps + clearedToolResults > 0)
    logEvent("info", "history.trimmed", requestId, {
      messages_total: conversation.messages.length,
      messages_sent: context.messages.length,
      dropped_turns: droppedTurns,
      dropped_steps: droppedSteps,
      cleared_tool_results: clearedToolResults,
    });
  const sentChars =
    promptChars(system, tools.definitions) + historySize(context.messages);
  try {
    const response = await requestModel(config, {
      system,
      messages: context.messages,
      tools: tools.definitions,
      onText,
      onGlimpse: options.onGlimpse,
      onWarning,
      signal,
      requestId,
      thinking,
    });
    spending.add(response.usage);
    if (!context.messages.some(isSizeGuessed))
      learnTokenSize(config, sentChars, response.usage);
    return response;
  } catch (error) {
    if (error instanceof ModelError && error.isTooLong) {
      logEvent("warn", "history.too_long", requestId, {
        chars_sent: sentChars,
        context_tokens: error.contextTokens,
      });
      learnOverflow(config, sentChars, error);
    }
    throw error;
  }
}

/** A reply, and what it came from: another model takes over when one is down. */
type Answer = {
  response: ModelResponse;
  conversation: Conversation;
  config: HarnessConfig;
};

/**
 * Asks the first model that is available. Moves on only after temporary
 * failures that outlast the retries, and never once text has been shown. Sends
 * less if the request was too long: the harness knows better then what fits.
 * Without the images that tools opened if the model may not take any.
 */
async function askAvailableModel(
  conversation: Conversation,
  config: HarnessConfig,
  options: StepOptions,
  overflows = 0,
): Promise<Answer> {
  let textShown = false;
  const onText = (text: string): void => {
    if (text) textShown = true;
    options.onText?.(text);
  };
  try {
    const response = await askModel(conversation, config, {
      ...options,
      onText,
    });
    return { response, conversation, config };
  } catch (error) {
    if (!(error instanceof ModelError) || textShown || options.signal?.aborted)
      throw error;
    // Thinking is only valid for the model and the messages that led to it.
    const sentAgain: Conversation = {
      ...conversation,
      thinkingFrom: conversation.messages.length,
    };
    if (error.isTooLong && overflows < MAX_OVERFLOWS)
      return askAvailableModel(sentAgain, config, options, overflows + 1);
    const unseen = error.mayRefuseFiles
      ? withoutToolImages(sentAgain)
      : undefined;
    if (unseen) {
      logEvent("warn", "model.images_removed", options.requestId, {
        error: error.message,
      });
      return askAvailableModel(unseen, config, options, overflows);
    }
    const [next, ...others] = config.fallbacks;
    if (!next || !error.transient) throw error;
    logEvent("warn", "model.fallback", options.requestId, {
      from: `${config.provider}:${config.model}`,
      to: `${next.provider}:${next.model}`,
    });
    options.onNotice?.(
      `${config.model} is not available. ${next.model} takes over for this message.`,
    );
    await learnProfile(next, options.signal);
    return askAvailableModel(
      sentAgain,
      { ...next, fallbacks: others },
      options,
    );
  }
}

/** The API takes thoughts back only with their signature. */
const isSigned = ({ providerMetadata = {} }: AssistantBlock): boolean =>
  Object.values(providerMetadata).some((data) => Boolean(data.signature));

/** Also true for a reply with nothing in it. */
const isOnlyThought = ({ content }: ModelResponse): boolean =>
  content.every(({ type }) => type === "thinking");

/** Runs the tools that a reply asks for. Returns what to add to the conversation. */
async function completeStep(
  response: ModelResponse,
  conversation: Conversation,
  config: HarnessConfig,
  options: StepOptions,
): Promise<{ added: Message[]; continues: boolean; stop?: NoProgress }> {
  const { content, stop_reason: stopReason } = response;
  // The model may end a turn without saying anything. The API does not accept
  // empty messages, so there is nothing to store then.
  const cutOff = stopReason === "max_tokens";
  if (content.length === 0) return { added: [], continues: false };
  if (isOnlyThought(response)) {
    // Some of the work may be in there. A message must not end with a thought.
    const kept: AssistantBlock[] = [
      ...content,
      cutOff ? THOUGHTS_END : STOPPED_SILENTLY,
    ];
    const added: Message[] = content.every(isSigned)
      ? [{ role: "assistant", content: kept }]
      : [];
    return { added, continues: false };
  }
  const reply: Message = { role: "assistant", content };
  const calls = content.filter((block) => block.type === "tool_use");
  if (calls.length === 0) return { added: [reply], continues: false };

  // Every tool call must be stored together with a result, or the API rejects
  // all later requests in the conversation.
  const usesTools = stopReason === "tool_use";
  const { journal, progress, blockTool } = options;
  const refusals = progress.refusals(calls);
  if (usesTools)
    journal?.stepStarted({
      ...conversation,
      messages: [...conversation.messages, reply],
    });
  const images: { call: ToolUseBlock; image: Attachment }[] = [];
  const results = usesTools
    ? await runToolCalls(calls, config, {
        ...options,
        folderInstructions: new FolderInstructions(
          Math.floor(
            profileOf(config).toolOutputChars * FOLDER_INSTRUCTIONS_SHARE,
          ),
          () => buildContext(conversation, limitsFor(config, options)).messages,
        ),
        onImage: (call, image) => images.push({ call, image }),
        blockTool: async (call) =>
          refusals.get(call.id) ?? (await blockTool?.(call)),
        onToolEnd: (call, result) => {
          journal?.toolFinished(result);
          options.onToolEnd?.(call, result);
        },
      })
    : calls.map((call) =>
        failedCall(
          call,
          cutOff
            ? "Not run: the response hit the output limit before this call was complete. Try again with a smaller input."
            : "Not run: the response stopped before tools could be used.",
        ),
      );
  const judged = progress.add(calls, results);
  // In the order of the calls, whichever was done first.
  const attachments = calls.flatMap((call) =>
    images.filter((each) => each.call === call).map(({ image }) => image),
  );
  const answer: Message = {
    role: "user",
    content: judged.results,
    ...(attachments.length > 0 && { attachments }),
  };
  return {
    added: [reply, answer],
    continues: usesTools || cutOff,
    stop: judged.stop,
  };
}

/** Has the model report on its work, or does so itself if that fails. */
async function reportOn(
  conversation: Conversation,
  stop: EarlyStop,
  config: HarnessConfig,
  options: StepOptions,
): Promise<string> {
  const { spending, requestId, onText, signal } = options;
  logEvent("warn", "turn.stopped_early", requestId, { reason: stop });
  let shown = "";
  try {
    spending.check();
    const { response } = await askAvailableModel(
      {
        ...conversation,
        messages: askForReport(conversation.messages, stop),
      },
      config,
      {
        ...options,
        onText: (text) => {
          shown += text;
          onText?.(text);
        },
      },
    );
    const text = responseText(response).trim();
    if (text) return text;
  } catch (error) {
    if (signal?.aborted) throw error;
    logEvent("warn", "turn.report_failed", requestId, {
      error: errorMessage(error),
    });
  }
  const { messages } = conversation;
  const report = ownReport(
    messages.slice(messages.findLastIndex(startsTurn)),
    stop,
  );
  onText?.(shown ? `\n\n${report}` : report);
  return report;
}

async function checkWork(
  { verification, requestId, system }: StepOptions,
  { messages }: Conversation,
  reply: string,
): Promise<Verdict | undefined> {
  const startedAt = performance.now();
  const verdict = await verification?.verify({ messages, system, reply });
  if (verdict)
    logEvent("info", "work.checked", requestId, {
      status: verdict.status,
      duration_ms: Math.round(performance.now() - startedAt),
    });
  return verdict;
}

/**
 * Runs one user turn. The given conversation is not modified; the returned one
 * has the full transcript, while each request sends only what fits the limits.
 */
export async function runAgentTurn(
  config: HarnessConfig,
  previous: Conversation,
  userInput: string,
  options: TurnOptions = {},
): Promise<AgentTurn> {
  const {
    onSave,
    spending = new Spending(config.maxTurnTokens, {
      turnCost: config.maxTurnCost,
    }),
  } = options;
  const spentBefore = spending.total;
  /** Includes what other agents spent on this turn. */
  const usage = () =>
    addUsage(previous.usage, usageSince(spentBefore, spending.total));
  await learnProfile(config, options.signal);
  // Read once per turn: a change makes earlier thinking invalid, see history.ts.
  const system = await buildSystemPrompt(
    options.instructions ?? GENERAL_AGENT.instructions,
    {
      memory: options.memory,
      contextTokens: profileOf(config).contextTokens,
    },
  );
  const tools = options.tools ?? new Toolbox(builtInTools);
  const { files = new KnownFiles() } = options;
  const stepOptions: StepOptions = {
    ...options,
    files,
    system,
    tools,
    spending,
    progress: new Progress(tools),
    requestId: options.requestId ?? crypto.randomUUID(),
    thinking: { isOff: false },
  };
  const { attachments = [] } = options;
  await files.sawAttached(attachments);
  const message: Message = {
    role: "user",
    content: userInput,
    ...(attachments.length > 0 && { attachments }),
  };
  let conversation: Conversation = {
    ...previous,
    system,
    thinkingFrom:
      system === previous.system
        ? previous.thinkingFrom
        : previous.messages.length,
    messages: [...previous.messages, message],
  };
  let current = config;
  let completedSteps = 0;
  let canSummarize = true;
  let limits = limitsFor(current, stepOptions);
  const repairs = new Repairs();
  /** The parts so far of a reply that goes on after the output limit. */
  let parts: string[] = [];
  /** Small models plan a tool call and then stop. Asked once for each time. */
  let askedToGoOn = false;
  /** It starts with the usual model again, which cannot use another's thinking. */
  const forNextTurn = (after: Conversation): Conversation =>
    current === config
      ? after
      : { ...after, thinkingFrom: after.messages.length };

  try {
    for (;;) {
      spending.check();
      const { maxHistoryChars: charsBefore } = limits;
      limits = limitsFor(current, stepOptions);
      // Other limits move what is cleared, and thinking depends on that.
      if (limits.maxHistoryChars !== charsBefore)
        conversation = {
          ...conversation,
          thinkingFrom: conversation.messages.length,
        };
      const cutoff = canSummarize
        ? summaryCutoff(conversation, limits)
        : undefined;
      if (cutoff !== undefined) {
        const summarized = await summarize(conversation, cutoff, current, {
          ...stepOptions,
          limits,
        });
        canSummarize = summarized !== undefined;
        if (summarized) {
          conversation = { ...summarized, usage: usage() };
          stepOptions.progress.forgetRuns();
          // Keep the summary even if the next request fails. Until a step is
          // complete, the user's message is not part of the saved conversation.
          onSave?.(
            completedSteps > 0
              ? forNextTurn(conversation)
              : { ...conversation, messages: previous.messages },
          );
          options.onSummarized?.(cutoff);
        }
      }

      const answer = await askAvailableModel(
        conversation,
        current,
        stepOptions,
      );
      const { response } = answer;
      current = answer.config;
      conversation = { ...answer.conversation, usage: usage() };
      const { added, continues, stop } = await completeStep(
        response,
        conversation,
        current,
        stepOptions,
      );
      completedSteps++;
      conversation = {
        ...conversation,
        messages: [...conversation.messages, ...added],
        usage: usage(),
      };
      // A local server may only know the window once it has loaded the model.
      await learnProfile(current, options.signal);
      const notice = windowNotice(current);
      if (notice) options.onNotice?.(notice);
      const earlyStop: EarlyStop | undefined =
        stop ??
        spending.nearlyUsedUp ??
        (completedSteps >= config.maxAgentSteps ? "max_steps" : undefined);
      // Only if there is a step left to answer it.
      const canHear = continues && !earlyStop && !options.signal?.aborted;
      const heard = canHear
        ? options.nextMessage?.(conversation.messages)
        : undefined;
      if (heard) {
        conversation = {
          ...conversation,
          messages: [...conversation.messages, heard],
        };
        await files.sawAttached(heard.attachments ?? []);
        // The user may want something done again.
        stepOptions.progress = new Progress(tools);
      }
      onSave?.(forNextTurn(conversation));
      const text = responseText(response);
      const goesOn =
        !continues &&
        !earlyStop &&
        response.stop_reason === "max_tokens" &&
        parts.length < MAX_CONTINUATIONS;
      if (goesOn) {
        logEvent("info", "model.reply_continued", stepOptions.requestId);
        parts.push(text);
        const thoughtOnly = isOnlyThought(response);
        // It can go on from its thoughts once. After that, or without them, it
        // would only think for as long again.
        if (thoughtOnly && (added.length === 0 || parts.length > 1))
          stepOptions.thinking.isOff = true;
        if (added.length > 0)
          conversation = {
            ...conversation,
            messages: [
              ...conversation.messages,
              thoughtOnly ? CONTINUE_THOUGHTS : CONTINUE,
            ],
          };
        continue;
      }
      // Without even a thought, it has nothing left to do.
      const stoppedSilently =
        !earlyStop &&
        response.stop_reason === "end_turn" &&
        response.content.length > 0 &&
        isOnlyThought(response);
      if (stoppedSilently && !askedToGoOn) {
        logEvent("info", "model.silent_reply", stepOptions.requestId);
        askedToGoOn = true;
        conversation = {
          ...conversation,
          messages: [...conversation.messages, CONTINUE_SILENT],
        };
        continue;
      }
      if (!continues) {
        const reply = [...parts, text].join("");
        const verdict = await checkWork(stepOptions, conversation, reply);
        const canRepair = response.stop_reason === "end_turn" && !earlyStop;
        const report = canRepair
          ? repairs.next(verdict?.failure, limits.maxHistoryChars)
          : undefined;
        if (!report)
          return {
            conversation: forNextTurn(conversation),
            text: reply,
            stopReason: response.stop_reason,
            verdict,
          };
        options.onNotice?.(`${verdict!.summary} The agent works on it.`);
        conversation = {
          ...conversation,
          messages: [...conversation.messages, report],
        };
        // Doing the same again is right now that something has to change.
        stepOptions.progress = new Progress(tools);
        continue;
      }

      parts = [];
      askedToGoOn = false;
      if (!earlyStop) continue;
      const report = await reportOn(
        conversation,
        earlyStop,
        current,
        stepOptions,
      );
      conversation = {
        ...conversation,
        messages: [
          ...conversation.messages,
          { role: "assistant", content: [{ type: "text", text: report }] },
        ],
        usage: usage(),
      };
      onSave?.(forNextTurn(conversation));
      return {
        conversation: forNextTurn(conversation),
        text: report,
        stopReason: earlyStop,
        verdict: await checkWork(stepOptions, conversation, report),
      };
    }
  } catch (error) {
    if (completedSteps > 0)
      throw new IncompleteTurnError(error, forNextTurn(conversation));
    throw error;
  }
}
