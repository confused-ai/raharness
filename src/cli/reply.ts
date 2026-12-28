import { folderNote } from "../agent/folder-note";
import { historySize } from "../agent/history";
import { withPlanNote } from "../agent/plan-note";
import { failureNote } from "../agent/verify";
import {
  IncompleteTurnError,
  runAgentTurn,
  type AgentTurn,
} from "../agent/turn";
import { errorMessage } from "../errors";
import { logEvent } from "../logger";
import { inConversation } from "../model/conversation";
import { ModelError } from "../model/errors";
import { withSkillHint, withSkillNote } from "../skills/skill-note";
import { dayOf, withEarlierWork } from "../storage/earlier-work-note";
import { fittingRules } from "../storage/memory";
import { withMemoryNote } from "../storage/memory-note";
import { withBackgroundNote } from "../tools/background-note";
import { printable } from "../printable";
import type { Attachment, Message, UserMessage } from "../types";
import { formatUsage, usageSince } from "../usage";
import {
  ANSWER_NEXT,
  approverFor,
  delegateTo,
  pluginContext,
  pluginHooks,
  settingWarner,
  skillsFor,
  toolsForMessage,
  type Work,
} from "./work";

const STOP_NOTICES: Record<string, string> = {
  max_tokens: "Response cut off at the MAX_TOKENS limit.",
  refusal:
    "The model declined to answer, or a content filter of its provider stopped it.",
  max_steps:
    "Stopped at the MAX_AGENT_STEPS limit. Send a message to continue.",
  max_turn_tokens:
    "Stopped at the MAX_TURN_TOKENS limit. Send a message to continue.",
  max_turn_cost:
    "Stopped at the MAX_TURN_COST limit. Send a message to continue.",
  max_day_cost:
    "Stopped at the MAX_DAY_COST limit. It starts again at midnight; /settings max_day_cost raises it now.",
  no_progress:
    "Stopped: the steps repeated themselves. Say how to go on, or try another model.",
  invalid_calls:
    "Stopped: the model could not write valid tool calls. Send a message to try again, or try another model.",
};

const MAX_SHOWN_CHARS = 60;

/** Whether a message of the user already came with this fact. */
const isSaid = (fact: string, earlier: Message[]): boolean =>
  earlier.some(
    ({ role, content }) =>
      role === "user" && typeof content === "string" && content.includes(fact),
  );

/** What to do when it may be the files that a model did not accept. */
function adviceFor(error: unknown, messages: Message[]): string {
  const cause = error instanceof IncompleteTurnError ? error.cause : error;
  const isRefused = cause instanceof ModelError && cause.mayRefuseFiles;
  const hasFiles = messages.some(
    (message) => message.role === "user" && message.attachments,
  );
  return isRefused && hasFiles
    ? "\nNot every model can read images and PDF files. You can choose another one with /model, or start over with /new."
    : "";
}

/**
 * Runs one turn of the active agent and shows it as it happens. Failures are
 * shown, never thrown; the result is undefined then.
 */
export async function replyTo(
  text: string,
  work: Work,
  attachments: Attachment[] = [],
): Promise<AgentTurn | undefined> {
  const {
    choice,
    session,
    view,
    permissions,
    plugins,
    skills,
    spending,
    memory,
    signal,
  } = work;
  const { agent, config } = choice.active;
  const requestId = crypto.randomUUID();
  const tools = toolsForMessage(
    text,
    choice.active,
    session.tools,
    requestId,
    session.conversation.messages,
  );
  const usageBefore = session.conversation.usage;

  logEvent("info", "turn.started", requestId, {
    agent: agent.name,
    input_chars: text.length,
    attachments: attachments.length,
  });
  const hooks = pluginHooks(work, agent.name, requestId);
  const who = { agent: agent.name, isHelper: false };
  plugins.emit("turnStart", { ...who, message: text });
  view.replyStarted();
  /** The skill that the user started, or else a hint at those that fit. */
  const withSkills = (typed: string, earlier: Message[]): string => {
    const facts = memory
      .matching(typed)
      .filter((fact) => !isSaid(fact, earlier));
    const rules = fittingRules(typed, memory).filter(
      (rule) => !facts.includes(rule) && !isSaid(rule, earlier),
    );
    const works = session.similarWork(typed, earlier);
    if (works.length > 0)
      view.note(
        `[Reminded the assistant of earlier work: ${works.map((work) => `"${printable(work.note.request, MAX_SHOWN_CHARS)}" (${dayOf(work)})`).join(", ")}]`,
      );
    const noted = withBackgroundNote(
      withEarlierWork(withMemoryNote(typed, facts, rules), works),
    );
    const started = skills.startedBy(typed);
    return started
      ? withSkillNote(noted, started)
      : withSkillHint(
          noted,
          skillsFor(typed, choice.active, skills, requestId, earlier),
        );
  };
  /** Adds what the agent has to know, in the order that `withoutNotes` expects. */
  const withNotes = (
    typed: string,
    earlier: Message[],
    more: string[] = [],
  ): string =>
    withPlanNote(
      [withSkills(typed, earlier), ...more].join("\n\n"),
      permissions.mode === "plan",
      earlier,
    );
  const nextMessage = (soFar: Message[]): UserMessage | undefined => {
    const next = view.sentMeanwhile();
    if (!next) return undefined;
    session.typed.push(next.text);
    return {
      role: "user",
      content: withNotes(next.text, soFar),
      ...(next.attachments.length > 0 && { attachments: next.attachments }),
    };
  };
  try {
    const earlier = session.conversation.messages;
    const isFirst = earlier.length === 0 && tools.find("search_files");
    const input = withNotes(
      text,
      earlier,
      [
        session.note,
        ...(await pluginContext(work, { ...who, message: text })),
        isFirst ? await folderNote() : undefined,
      ].filter((note) => note !== undefined),
    );
    const turn = await inConversation(session.id, () =>
      runAgentTurn(config, session.conversation, input, {
        attachments,
        nextMessage,
        instructions: agent.instructions,
        tools,
        onText: (chunk) => view.replyText(chunk),
        onGlimpse: (glimpse) => view.glimpse?.(glimpse),
        onNotice: (notice) => view.note(`\n[${notice}]`),
        onSave: (conversation) => session.update(conversation),
        onSummarized: (messages) =>
          plugins.emit("summarized", {
            conversation: session.id,
            messages,
            byUser: false,
          }),
        journal: session.journal,
        files: session.files,
        turnFiles: work.verification ?? work.files,
        // In plan mode there is nothing to check yet.
        verification:
          permissions.mode === "plan" ? undefined : work.verification,
        onWarning: settingWarner(work),
        blockTool: hooks.blockTool,
        askAbout: hooks.askAbout,
        changeResult: hooks.changeResult,
        approveTool: approverFor(work, config, {
          agent: agent.name,
          requestId,
        }),
        onToolStart: (call) => view.toolStarted(call),
        onToolOutput: (call, latest) => view.toolOutput(call, latest),
        onToolEnd: (call, result) => {
          view.toolEnded(call, result);
          hooks.toolEnded(call, result);
        },
        runAgent: (request) => delegateTo(request, work),
        knowledge: work.knowledge,
        spending,
        memory: memory.prompt,
        signal,
        requestId,
      }),
    );
    const { messages, usage } = turn.conversation;
    const used = usageSince(usageBefore, usage);
    view.replyEnded(formatUsage(used), STOP_NOTICES[turn.stopReason], {
      text: turn.text,
      stopReason: turn.stopReason,
      verdict: turn.verdict,
      usage: used,
      conversation: session.savedId,
    });
    session.note = failureNote(turn.verdict?.failure);
    if (turn.verdict?.status === "failed")
      view.problem(`\n[${turn.verdict.summary}]`);
    else if (turn.verdict) view.note(`\n[${turn.verdict.summary}]`);
    logEvent("info", "turn.finished", requestId, {
      history_messages: messages.length,
      history_chars: historySize(messages),
    });
    plugins.emit("turnEnd", { ...who, reply: turn.text });
    return turn;
  } catch (error) {
    if (signal.reason === ANSWER_NEXT) {
      view.note("[Stopped to answer your next message.]");
      logEvent("info", "turn.stopped", requestId);
      plugins.emit("turnEnd", { ...who, error: errorMessage(error) });
      return undefined;
    }
    const what = signal.aborted
      ? "Stopped."
      : `Request failed: ${errorMessage(error)}`;
    // onSave has already stored whatever was completed.
    const kept =
      error instanceof IncompleteTurnError
        ? "The completed steps were kept in conversation history. Send a message to continue, or enter /exit."
        : "Your message was not added to conversation history. You can retry or enter /exit.";
    const sent: Message = { role: "user", content: text };
    if (attachments.length > 0) sent.attachments = attachments;
    const { messages } =
      error instanceof IncompleteTurnError
        ? error.conversation
        : session.conversation;
    const advice = signal.aborted ? "" : adviceFor(error, [...messages, sent]);
    view.problem(`\n${what}${advice}\n${kept}`);
    logEvent("error", "turn.failed", requestId, { error: errorMessage(error) });
    plugins.emit("turnEnd", { ...who, error: errorMessage(error) });
    return undefined;
  }
}
