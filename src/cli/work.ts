import { realpathSync } from "node:fs";
import { historySize, newConversation } from "../agent/history";
import type { DayCosts, Spending } from "../agent/spending";
import { runAgentTurn, type AgentTurn } from "../agent/turn";
import { TurnFiles } from "../agent/turn-files";
import type { Verification } from "../agent/verify";
import { DELEGATE } from "../agents/delegate";
import { errorMessage } from "../errors";
import type { Knowledge, Outcome } from "../knowledge/knowledge";
import { reusedAnswer, reusedFrom } from "../knowledge/reuse-note";
import { TaskRecord } from "../knowledge/task-record";
import { logEvent } from "../logger";
import { memoryFiles } from "../paths";
import { OutsideText } from "../permissions/outside";
import type { PluginTurn } from "../plugins/api";
import { contextNote } from "../plugins/context-note";
import type { PluginHost } from "../plugins/host";
import type { Skill } from "../skills/load";
import { matchingSkills } from "../skills/match";
import { skillsIn, USE_SKILL, withSkillHint } from "../skills/skill-note";
import type { SkillSet } from "../skills/skill-set";
import type { FileHistory } from "../storage/file-history";
import { fittingRules, Memory } from "../storage/memory";
import { withMemoryNote } from "../storage/memory-note";
import type { UndoPoint } from "../storage/transcript";
import { Toolbox } from "../tools";
import { fileToolsWithin } from "../tools/only-within";
import { ToolLoader } from "../tools/tool-index";
import { updateParts } from "../tools/update-parts";
import { updateTasks } from "../tools/update-tasks";
import type { AgentAnswer, AgentRequest, Tool } from "../tools/tool";
import type {
  HarnessConfig,
  Message,
  ToolApproval,
  ToolResultBlock,
  ToolUseBlock,
} from "../types";
import { printable } from "../printable";
import type { ActiveAgent, AgentChoice } from "./agent-choice";
import { withoutLabels } from "./attachments";
import { startVerification, type ProjectChecks } from "./checks";
import { spendingFor } from "./costs";
import { judgeOf, modelJudge, NO_JUDGE, type Judge } from "./judge";
import { taskQuestion } from "./known-task";
import type { Permissions } from "./permissions";
import type { Session } from "./session";
import type { Helper, View } from "./view";

const HELPER_NOTE = `You are doing this task for another agent, not for the user directly:
- You cannot ask questions. If something is unclear, make a sensible choice and mention it.
- Only your final message is passed on. Put the complete result in it, and say what you could not do or check.`;

const changesNote = (
  paths: string[],
): string => `- You may only create and change these files and folders: ${paths.join(", ")}. Other agents may be changing other files right now, so do not be surprised by them.
- You cannot run commands. Say what should be run to check your work.`;

const MAX_SHOWN_TASK_CHARS = 100;

/** Why work was stopped when another message should be answered first. */
export const ANSWER_NEXT = new DOMException(
  "Stopped for the next message.",
  "AbortError",
);

/** Everything that the agents working on one user message share. */
export type Work = {
  choice: AgentChoice;
  session: Session;
  view: View;
  permissions: Permissions;
  /** Whether text from outside has come into the conversation. */
  outside: OutsideText;
  plugins: PluginHost;
  skills: SkillSet;
  spending: Spending;
  /** What everything of today has cost. Not set if that is not known. */
  costs?: DayCosts;
  /** What the user asked agents to remember. */
  memory: Memory;
  /** What the files were before the message. */
  files: TurnFiles;
  /** Says whether the project is still in order. Not set without checks. */
  verification?: Verification;
  /** The way back to before the message. */
  undoPoint: UndoPoint;
  /** Results that agents need not work out again. */
  knowledge?: Knowledge;
  signal: AbortSignal;
};

export function startWork(
  choice: AgentChoice,
  session: Session,
  view: View,
  permissions: Permissions,
  plugins: PluginHost,
  skills: SkillSet,
  openHistory: () => Promise<FileHistory>,
  signal: AbortSignal,
  knowledge?: Knowledge,
  checks?: ProjectChecks,
  costs?: DayCosts,
): Work {
  const undoPoint = session.undoPoint();
  // Saved at once, so that it can also be undone after a crash.
  const files = new TurnFiles(openHistory, (before) =>
    session.addUndoPoint({ ...undoPoint, before }),
  );
  const timeoutMs = choice.active.config.checkTimeoutMs;
  const verification =
    checks && timeoutMs > 0
      ? startVerification({
          project: checks,
          files,
          view,
          inTurn: permissions.inTurn,
          timeoutMs,
          signal,
        })
      : undefined;
  return {
    choice,
    session,
    view,
    permissions,
    outside: new OutsideText(session.conversation.messages, session.note),
    plugins,
    skills,
    spending: spendingFor(choice.active.config, costs),
    costs,
    memory: Memory.read(memoryFiles(realpathSync(process.cwd()))),
    files,
    verification,
    undoPoint,
    knowledge,
    signal,
  };
}

/** Records what the work has changed, so that it can be undone. */
export async function finishWork(work: Work): Promise<void> {
  const { choice, view, session, files, undoPoint } = work;
  const before = await files.before();
  const after = await files.now();
  const { length } = session.conversation.messages;
  if (before || length > undoPoint.messageCount)
    session.addUndoPoint({
      ...undoPoint,
      before,
      after,
      problem: files.problem,
    });
  if (!files.problem) return;
  const warning = `[/undo cannot bring back files here. ${files.problem}]`;
  if (choice.isNewWarning(warning)) view.note(warning);
}

/** Decides about the tool calls of the active agent, or of a helper. */
export function approverFor(
  work: Work,
  config: HarnessConfig,
  caller: { agent: string; requestId: string },
  helper?: Helper,
): ToolApproval {
  const { permissions, session, view, outside, spending, signal } = work;
  const requests = session.typed;
  const judging = judgeOf(config);
  const judge: Judge = judging
    ? modelJudge({ config: judging, requests, spending, signal })
    : async () => {
        settingWarner(work)(NO_JUDGE);
        return false;
      };
  return permissions.approver({
    ...caller,
    view,
    signal,
    helper,
    outside,
    judge,
  });
}

/**
 * Lets the user's rules and plugins stop the tool calls of an agent, also of a
 * helper, and lets plugins follow them and change what comes back.
 */
export const pluginHooks = (
  { permissions, plugins, outside }: Work,
  agent: string,
  requestId: string,
) => ({
  blockTool: async (call: ToolUseBlock): Promise<string | undefined> => {
    const denial = await permissions.denial(call, { agent, requestId });
    if (denial !== undefined) return denial;
    const { name: tool, input } = call;
    const decision = await plugins.check({ tool, input, agent });
    if (!decision) return undefined;
    if ("blocked" in decision) {
      const by = `plugin: ${decision.plugin}`;
      permissions.decided(call, { agent, requestId }, false, by);
      return decision.blocked;
    }
    permissions.mustAsk(call, decision.ask);
  },
  askAbout: (call: ToolUseBlock) => permissions.askAbout(call),
  changeResult: async (call: ToolUseBlock, result: ToolResultBlock) => {
    const changed = await plugins.changeResult({
      tool: call.name,
      input: call.input,
      agent,
      output: result.content,
      failed: Boolean(result.is_error),
    });
    return (
      changed && {
        content: changed.output,
        note: `Changed by the user's ${changed.by.length > 1 ? "plugins" : "plugin"} ${changed.by.join(", ")}.`,
      }
    );
  },
  toolEnded: (call: ToolUseBlock, result: ToolResultBlock): void => {
    outside.add(call);
    plugins.emit("toolEnd", {
      tool: call.name,
      input: call.input,
      agent,
      output: result.content,
      failed: Boolean(result.is_error),
    });
  },
});

/** What plugins add to a message. Anyone may have written the text in it. */
export async function pluginContext(
  { plugins, outside, signal }: Work,
  turn: PluginTurn,
): Promise<string[]> {
  const text = await plugins.contextFor(turn, signal);
  if (text === undefined) return [];
  outside.addUnknown();
  return [contextNote(text)];
}

/** Tells the user, but only once, that a setting has no effect. */
export const settingWarner =
  ({ choice, view }: Work) =>
  (warning: string): void => {
    if (choice.isNewWarning(warning)) view.note(warning);
  };

/** The skills that seem to fit a message and that the agent has not read yet. */
export function skillsFor(
  text: string,
  { agent, tools }: Pick<ActiveAgent, "agent" | "tools">,
  skills: SkillSet,
  requestId: string,
  earlier: Message[] = [],
): Skill[] {
  if (!tools.definitions.some(({ name }) => name === USE_SKILL)) return [];
  const loaded = skillsIn(earlier);
  const matching = matchingSkills(
    withoutLabels(text),
    skills.forAgent(agent),
  ).filter(({ name }) => !loaded.has(name));
  if (matching.length > 0)
    logEvent("info", "skills.matched", requestId, {
      skills: matching.map(({ name }) => name).join(", "),
    });
  return matching;
}

/** The tools to send with a message: all, or if there are many, those that fit. */
export function toolsForMessage(
  text: string,
  { tools, config }: Pick<ActiveAgent, "tools" | "config">,
  loader: ToolLoader,
  requestId: string,
  earlier: Message[] = [],
): Toolbox {
  const view = loader.view(tools, config);
  const loaded = loader.loadFor(text, view, historySize(earlier));
  if (loaded.length > 0)
    logEvent("info", "tools.loaded", requestId, { tools: loaded.join(", ") });
  return view;
}

/** The user only follows the lists of the agent they talk to. */
const helperTools = (tools: Tool[]): Tool[] =>
  tools.filter((tool) => tool !== updateTasks && tool !== updateParts);

/**
 * Has an agent do a task in a conversation of its own, which is not kept.
 * `title` is what the user sees of the task. `limits` tells it what it may not
 * do. The `record` in the result is what it looked at.
 */
export async function runHelper(
  { agent, config }: ActiveAgent,
  tools: Tool[],
  task: string,
  work: Work,
  { title = task, limits }: { title?: string; limits?: string } = {},
): Promise<AgentTurn & { record: TaskRecord }> {
  const { view, plugins, skills, spending, memory, knowledge, signal } = work;
  const requestId = crypto.randomUUID();
  const usable = toolsForMessage(
    task,
    { tools: new Toolbox(helperTools(tools)), config },
    new ToolLoader(),
    requestId,
  );
  const record = new TaskRecord(usable);
  const details = { agent: agent.name };
  const helper: Helper = { id: requestId, name: agent.name, task: title };
  logEvent("info", "helper.started", requestId, details);
  view.helperStarted(helper);
  const hooks = pluginHooks(work, agent.name, requestId);
  const who = { agent: agent.name, isHelper: true };
  plugins.emit("turnStart", { ...who, message: task });
  try {
    const input = [
      withSkillHint(
        withMemoryNote(task, memory.matching(task), fittingRules(task, memory)),
        skillsFor(task, { agent, tools: usable }, skills, requestId),
      ),
      ...(await pluginContext(work, { ...who, message: task })),
    ].join("\n\n");
    const turn = await runAgentTurn(config, newConversation(), input, {
      instructions: [agent.instructions, "", HELPER_NOTE, limits]
        .filter((part) => part !== undefined)
        .join("\n"),
      tools: usable,
      blockTool: hooks.blockTool,
      askAbout: hooks.askAbout,
      changeResult: hooks.changeResult,
      approveTool: approverFor(
        work,
        config,
        { agent: agent.name, requestId },
        helper,
      ),
      onWarning: settingWarner(work),
      onToolStart: (call) => view.toolStarted(call, helper),
      onToolEnd: (call, result) => {
        record.add(call, result);
        view.toolEnded(call, result, helper);
        hooks.toolEnded(call, result);
      },
      spending,
      memory: memory.prompt,
      turnFiles: work.verification ?? work.files,
      knowledge,
      signal,
      requestId,
    });
    logEvent("info", "helper.finished", requestId, details);
    view.helperEnded(helper);
    plugins.emit("turnEnd", { ...who, reply: turn.text });
    return { ...turn, record };
  } catch (error) {
    logEvent("warn", "helper.failed", requestId, {
      ...details,
      error: errorMessage(error),
    });
    view.helperEnded(helper, errorMessage(error));
    plugins.emit("turnEnd", { ...who, error: errorMessage(error) });
    throw error;
  }
}

/** Answers a `delegate` call: with what is known, or else by having it done. */
export async function delegateTo(
  request: AgentRequest,
  work: Work,
): Promise<AgentAnswer> {
  const { agent: name, task, fullAccess, changes } = request;
  const { knowledge, view, signal } = work;
  const helper = work.choice.prepare(name);
  // Without `delegate`, so that agents cannot start each other without end.
  const tools = helper.tools.tools.filter(
    ({ definition, readOnly }) =>
      definition.name !== DELEGATE && (fullAccess || readOnly),
  );
  if (changes) {
    const writing = await fileToolsWithin(helper.tools.tools, changes);
    if (writing.length === 0)
      throw new Error(`The ${name} agent has no tools that change files.`);
    tools.push(...writing);
  }
  const doTask = async (): Promise<Outcome> => {
    const turn = await runHelper(helper, tools, task, work, {
      limits: changes && changesNote(changes),
    });
    const { text, stopReason, record } = turn;
    if (stopReason !== "end_turn" || !text)
      return {
        result: `${text}\n[The agent stopped early: ${stopReason}]`,
        basis: async () => undefined,
      };
    return {
      result: text,
      basis: () => record.basis(),
      maxAgeMs: record.maxAgeMs,
      artifacts: [...record.artifacts],
    };
  };
  if (!knowledge || helper.config.reuseMinutes === 0)
    return { text: (await doTask()).result };

  const usable = new Toolbox(helperTools(tools));
  const question = await taskQuestion(request, helper, usable, work);
  const asker = {
    requestId: crypto.randomUUID(),
    signal,
    onWait: () =>
      view.note(
        `[${name} agent is already doing this. Waiting for its result.]`,
      ),
  };
  const answer = reusedAnswer(
    (await knowledge.find(question, asker)) ??
      (await knowledge.run(question, doTask, asker)),
  );
  if (answer.note) {
    work.outside.addUnknown();
    view.note(
      `[${name} agent: reused its result from ${reusedFrom(answer.note)}: ${printable(task, MAX_SHOWN_TASK_CHARS)}]`,
    );
  }
  return answer;
}
