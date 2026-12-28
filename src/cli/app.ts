import chalk from "chalk";
import { realpathSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { historyLimits, promptChars } from "../agent/budget";
import { contextUse } from "../agent/history";
import { delegateTool } from "../agents/delegate";
import { loadAgents } from "../agents/load";
import { Browser } from "../browser/browser";
import { findChrome } from "../browser/find-chrome";
import { errorMessage } from "../errors";
import { Knowledge } from "../knowledge/knowledge";
import { configureLogger, flushLogs, logEvent } from "../logger";
import { McpServers } from "../mcp/servers";
import { SignIns } from "../mcp/sign-ins";
import { ToolLists } from "../mcp/tool-lists";
import {
  mcpSettingsFile,
  mcpToolsFile,
  memoryFiles,
  schedulesFolder,
  signInsFile,
  userFolder,
} from "../paths";
import { PluginHost } from "../plugins/host";
import { connectionWarmer } from "../model/warm";
import { loadRules } from "../permissions/load";
import { closePlugin, loadPlugins, type Plugin } from "../plugins/load";
import { Schedules } from "../schedule/schedules";
import { systemScheduler } from "../schedule/system";
import { TaskScheduler } from "../schedule/task-scheduler";
import { openSkills } from "../skills/open";
import { tidySkills } from "../skills/tidy";
import { useSkillTool } from "../skills/use-skill";
import { CostStore } from "../storage/cost-store";
import { DecisionStore } from "../storage/decision-store";
import { FileHistory } from "../storage/file-history";
import { KnowledgeStore } from "../storage/knowledge-store";
import { dayOf, describeWork } from "../storage/earlier-work-note";
import { Memory } from "../storage/memory";
import { SessionStore } from "../storage/session-store";
import { builtInTools } from "../tools";
import { background } from "../tools/background";
import { forgetTool, rememberTool } from "../tools/remember";
import {
  runCommand as plainRunCommand,
  runCommandTool,
} from "../tools/run-command";
import { scheduleTaskTool } from "../tools/schedule-task";
import { searchConversationsTool } from "../tools/search-conversations";
import { useBrowserTool } from "../tools/use-browser";
import { createMediaTool } from "../tools/create-media";
import { webSearchTool } from "../tools/web-search";
import { withoutControls } from "../printable";
import type { Tool } from "../tools/tool";
import { costText, totalTokens } from "../usage";
import { AgentChoice } from "./agent-choice";
import { decisionsCommand, summarizeCall } from "./decisions-command";
import { goalIn, pursueGoal } from "./goal";
import { checkActiveModel, isModelCheck } from "./model-check";
import { ProjectChecks } from "./checks";
import { isInstalled, scheduledCommand } from "../installed";
import { copyCommand } from "./clipboard";
import { compact, compactRequest } from "./compact";
import { costLimitProblem, describeCosts } from "./costs";
import { backgroundCommand } from "./background-command";
import { helpText, listCommands, type Command } from "./commands";
import { keysCommand } from "./keys-command";
import { knowledgeCommand } from "./knowledge-command";
import { learn, learnByItself, learnRequest } from "./learn";
import { learnLessons, savesLessons } from "./lessons";
import { ListedModels } from "./listed-models";
import { MessageLoop } from "./loop";
import { changeMcp, isMcpChange, mcpCommand } from "./mcp-command";
import { openBrowser } from "./open-browser";
import { JsonView } from "./json-view";
import { PlainView } from "./plain-view";
import { replyAndPlan } from "./plan";
import { changePlugins, isPluginChange } from "./plugin-changes";
import { Session } from "./session";
import { Permissions } from "./permissions";
import {
  isScheduleCommand,
  newAnswers,
  scheduleChoices,
  scheduleCommand,
  type Told,
} from "./schedule-command";
import { savedSettingsProblem } from "./scheduled-settings";
import {
  modelChoices,
  settingChoices,
  settingsCommand,
  valueChoices,
} from "./settings-command";
import {
  skillChoices,
  skillCommands,
  skillsCommand,
  waitingSkills,
} from "./skills-command";
import { changeSkills, isSkillChange } from "./skill-changes";
import { isUndo, undoLastMessage } from "./undo";
import type { Controls, Status, UserText, View } from "./view";
import { ANSWER_NEXT, finishWork, startWork, type Work } from "./work";

/** How long an orderly end may take after a signal, before the process just exits. */
const SHUTDOWN_MS = 10_000;

/** How long closing waits for a rule that is still being written. */
const MAX_LESSON_WAIT_MS = 10_000;
const MAX_LISTED_WORK = 20;

/** How often an open harness looks for new answers of scheduled tasks. */
const ANSWERS_MS = 5_000;

const isJson = (): boolean => process.argv.includes("--json");
/** Otherwise a script or another program reads what is printed. */
const isForPerson = (): boolean => process.stdout.isTTY && !isJson();

/** The interactive interface, or plain text for pipes, scripts and simple terminals. */
async function createView(controls: Controls): Promise<View> {
  if (isJson()) return new JsonView(controls);
  const isInteractive =
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    Bun.env.TERM !== "dumb" &&
    !process.argv.includes("--plain");
  if (!isInteractive) return new PlainView(controls);
  // First of all: what is typed until Ink itself does this would be lost.
  process.stdin.setRawMode(true);
  // Only loaded when needed, as it takes a moment.
  const [{ TerminalView }, { detectTheme }] = await Promise.all([
    import("./terminal/view"),
    import("./terminal/theme"),
  ]);
  await detectTheme();
  return new TerminalView(controls);
}

/** What was asked for when starting: to go on with a saved conversation. */
function openingCommand(args: string[]): string | undefined {
  if (args.includes("--continue")) return "/resume";
  const at = args.indexOf("--resume");
  if (at < 0) return undefined;
  const id = args[at + 1];
  return id && !id.startsWith("--") ? `/resume ${id}` : "/sessions";
}

/** The way back to a conversation, once the terminal is the user's again. */
function showWayBack(id: string): void {
  if (isInstalled) {
    console.log(
      chalk.dim(`\nResume this conversation with:\nraharness --resume ${id}`),
    );
    return;
  }
  const file = process.argv[1];
  const near = relative(process.cwd(), file);
  const path = near.startsWith("..") ? file : near;
  const shown = /^[\w./-]+$/.test(path)
    ? path
    : `'${path.replaceAll("'", "'\\''")}'`;
  console.log(
    chalk.dim(`\nResume this conversation with:\nbun ${shown} --resume ${id}`),
  );
}

/** Without it the harness still works, but `/decisions` has nothing to show. */
function openDecisions(view: View): DecisionStore | undefined {
  try {
    const decisions = new DecisionStore(undefined, undefined, (problem) =>
      view.problem(problem),
    );
    const days = historyDays();
    if (days) decisions.forgetCallsOlderThan(days);
    return decisions;
  } catch (error) {
    view.problem(`Decisions are not saved: ${errorMessage(error)}`);
    return undefined;
  }
}

/** After how many days conversations are deleted, if the user has set that. */
function historyDays(): number | undefined {
  const days = Bun.env.HISTORY_DAYS?.trim() ?? "";
  return /^[1-9]\d{0,4}$/.test(days) ? Number(days) : undefined;
}

/** Without a store the harness still works, but forgets conversations on exit. */
function openStore(view: View): SessionStore | undefined {
  try {
    const store = new SessionStore(Bun.env.HISTORY_DIR);
    if (store.notice) view.problem(store.notice);
    const days = historyDays();
    if (days) store.deleteOlderThan(days);
    else if (Bun.env.HISTORY_DAYS?.trim())
      view.problem(
        "HISTORY_DAYS must be a whole number of 1 or more; no old conversations were deleted.",
      );
    return store;
  } catch (error) {
    view.problem(`Conversations will not be saved: ${errorMessage(error)}`);
    return undefined;
  }
}

/** Mistakes in the settings are shown, but never stop the harness. */
async function connectMcp(view: View, plugins: Plugin[]): Promise<McpServers> {
  const servers = new McpServers({
    file: mcpSettingsFile(),
    folder: userFolder(),
    lists: new ToolLists(mcpToolsFile()),
    signIns: new SignIns(signInsFile()),
  });
  await servers.open(plugins, (count) =>
    view.note(`Connecting to ${count} MCP server${count === 1 ? "" : "s"}...`),
  );
  return servers;
}

/** Of tools with the same name, only the first is kept: none is replaced unseen. */
function withoutClashes(tools: Tool[], view: View): Tool[] {
  const names = new Set<string>();
  return tools.filter(({ definition: { name } }) => {
    if (names.has(name))
      view.problem(`Another tool named ${name} was left out.`);
    return !names.has(name) && names.add(name);
  });
}

/** Answers a message, or runs the command of a plugin, which can send one. */
async function answer(
  { text, attachments }: UserText,
  work: Work,
): Promise<void> {
  const result = await work.plugins.runCommand(text, work.signal);
  if (typeof result === "string") work.view.note(result);
  else if (!work.signal.aborted)
    await replyAndPlan(result?.prompt ?? text, work, attachments);
}

/** Without it every call runs, as if nothing were known. */
function openKnowledge(view: View): Knowledge | undefined {
  try {
    return new Knowledge(new KnowledgeStore(Bun.env.HISTORY_DIR));
  } catch (error) {
    view.problem(
      `Earlier results will not be used again: ${errorMessage(error)}`,
    );
    return undefined;
  }
}

/** Without it the harness still works, but knows only what each message costs. */
function openCosts(view: View): CostStore | undefined {
  try {
    return new CostStore();
  } catch (error) {
    view.problem(`Costs per day are not counted: ${errorMessage(error)}`);
    return undefined;
  }
}

/** Lists what is noted of earlier work, with the way to get rid of it. */
function workCommand(input: string, session: Session): string | undefined {
  if (!/^\/memory\s+work$/i.test(input)) return undefined;
  if (!session.usesWorkNotes) return "WORK_NOTES=off: no earlier work is used.";
  const works = session.allWork();
  if (works.length === 0) return "No work is noted in this folder yet.";
  const older = works.length - MAX_LISTED_WORK;
  return [
    ...works
      .slice(0, MAX_LISTED_WORK)
      .map((work) =>
        [
          `${dayOf(work)}, conversation ${work.session}`,
          ...describeWork(work).map((line) => `  ${withoutControls(line)}`),
        ].join("\n"),
      ),
    ...(older > 0 ? [`${older} older not shown.`] : []),
    "These are made from your saved conversations. /delete with the conversation takes its notes away too.",
  ].join("\n\n");
}

function memoryCommand(input: string): string | undefined {
  if (input.toLowerCase() !== "/memory") return undefined;
  const files = memoryFiles(realpathSync(process.cwd()));
  const { everywhere, folder } = Memory.read(files);
  const parts = [
    ...(everywhere.length > 0
      ? [
          `${everywhere.join("\n")}\nEdit or delete ${files.everywhere} to change this.`,
        ]
      : []),
    ...(folder.length > 0
      ? [
          `Only in this folder:\n${folder.join("\n")}\nEdit or delete ${files.folder} to change this.`,
        ]
      : []),
  ];
  return parts.length > 0
    ? parts.join("\n\n")
    : "Nothing yet. Ask the assistant to remember something. What you correct is saved here by itself.";
}

/** Tasks for the folder that the user is in. */
const openTasks = (folder: string): TaskScheduler =>
  new TaskScheduler({
    schedules: new Schedules(schedulesFolder()),
    system: systemScheduler(),
    startFor: (name) => ({
      command: scheduledCommand(name),
      path: Bun.env.PATH ?? "",
    }),
    folder,
    settingsProblem: savedSettingsProblem,
  });

type OtherInterface = {
  createView: (controls: Controls) => View;
  /** What the agent is told with the first message. */
  note: string;
};

/** For a session with the user, but not in the terminal. */
export type RemoteSession = OtherInterface & { hasUser: true };

/** For a session with one task and nobody who can answer. */
export type UnattendedRun = OtherInterface & {
  hasUser?: false;
  /** What the user allowed for it; see `approvalScope`. */
  allowed: string[];
  onGoalMissed: () => void;
};

/** Returns the id of the conversation, if it is saved. */
export async function runCli(
  other?: UnattendedRun | RemoteSession,
): Promise<string | undefined> {
  const unattended = other?.hasUser ? undefined : other;
  const remote = other?.hasUser ? other : undefined;
  const isAtTerminal = !other && isForPerson();
  const hasPerson = remote !== undefined || isAtTerminal;
  configureLogger(Bun.env.LOG_FILE);
  let store: SessionStore | undefined;
  let knowledge: Knowledge | undefined;
  let costs: CostStore | undefined;
  let decisions: DecisionStore | undefined;
  let mcp: McpServers | undefined;
  let plugins: PluginHost | undefined;
  let browser: Browser | undefined;
  /** Set while the assistant is working. */
  let turn: AbortController | undefined;
  let stopping = false;
  /** Ends what is learned in the background when the harness closes. */
  const learning = new AbortController();
  /** The rules that are being written, one after the other. */
  let lessons: Promise<void> = Promise.resolve();
  /** Looks for answers of scheduled tasks while the harness is open. */
  let answersTimer: ReturnType<typeof setInterval> | undefined;
  let session: Session | undefined;
  /** Tells the plugins that the user is done with the conversation. */
  let leaveConversation: (messages?: number) => void = () => undefined;
  /** Opened by the first change. A failure is kept as well, so it is final. */
  let history: Promise<FileHistory> | undefined;
  const openHistory = () => (history ??= FileHistory.open(process.cwd()));

  /** Ctrl-C stops the current reply, or quits if there is none to stop. */
  const interrupt = (): void => {
    if (turn && !turn.signal.aborted) {
      view.workStopping();
      turn.abort();
      return;
    }
    if (stopping) process.exit(130);
    stopping = true;
    process.exitCode = 130;
    void view.close();
  };

  const answerNext = (): void => {
    if (!turn || turn.signal.aborted) return;
    view.workStopping(true);
    turn.abort(ANSWER_NEXT);
  };

  /** Ends in order: the turn stops, what it did is saved, and everything closes. */
  const shutDown = (exitCode: number): void => {
    stopping = true;
    process.exitCode = exitCode;
    setTimeout(() => process.exit(exitCode), SHUTDOWN_MS).unref();
    if (turn) turn.abort();
    else void view.close();
  };

  /** Nothing waited for this work, so nothing depends on it either. */
  const backgroundFailed = (error: unknown): void => {
    logEvent("error", "harness.unhandled_rejection", "harness", {
      error: errorMessage(error),
    });
    if (!stopping)
      view.problem(
        `Something failed in the background: ${errorMessage(error)}`,
      );
  };

  /** What state things are in is unknown now, so going on would not be safe. */
  const crashed = (error: unknown): void => {
    logEvent("error", "harness.uncaught_exception", "harness", {
      error: errorMessage(error),
    });
    if (stopping) return;
    try {
      view.problem(`The harness has to stop: ${errorMessage(error)}`);
    } finally {
      shutDown(1);
    }
  };

  const { rules, problems: ruleProblems } = await loadRules();
  const permissions = new Permissions(rules, unattended?.allowed);
  /** Does something once the model to use is known. */
  let typing = (): void => {};
  const view = await (other?.createView ?? createView)({
    interrupt,
    answerNext,
    nextMode: () => permissions.nextMode(),
    typing: () => typing(),
  });
  try {
    // They would outlive the harness, also if it has to exit at once.
    process.on("exit", () => background.killAll());
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", () => shutDown(143));
    process.on("SIGHUP", () => shutDown(129));
    process.on("unhandledRejection", backgroundFailed);
    process.on("uncaughtException", crashed);

    // It must exist to be protected from commands; see settingsPaths.
    await mkdir(userFolder(), { recursive: true, mode: 0o700 }).catch(
      () => undefined,
    );
    const loaded = await loadPlugins();
    const host = new PluginHost(loaded, (problem) => view.problem(problem));
    plugins = host;
    const agentsWith = (from: Plugin[]) =>
      loadAgents(
        join(userFolder(), "agents"),
        from.flatMap((plugin) => plugin.agents),
      );
    const loadedAgents = await agentsWith(host.plugins);
    let { agents } = loadedAgents;
    const opened = await openSkills(host.plugins);
    const { skills } = opened;
    const servers = await connectMcp(view, host.plugins);
    mcp = servers;
    const missingSkills = (): string[] =>
      [...agents.values()].flatMap((agent) =>
        skills
          .missingFor(agent)
          .map(
            (name) =>
              `The ${agent.name} agent names a skill that is not there: ${name}`,
          ),
      );
    for (const problem of [
      ...ruleProblems,
      ...loaded.problems,
      ...loadedAgents.problems,
      ...opened.problems,
      ...missingSkills(),
      ...mcp.problems,
    ])
      view.problem(problem);
    const webSearch = webSearchTool(Bun.env);
    const createMedia = createMediaTool(Bun.env);
    const chrome = findChrome(Bun.env);
    if (chrome) browser = new Browser(chrome);
    const workspace = realpathSync(process.cwd());
    const facts = memoryFiles(workspace);
    const tasks = openTasks(workspace);
    const ownTools = [
      ...builtInTools.map((tool) =>
        tool === plainRunCommand ? runCommandTool(skills) : tool,
      ),
      ...(webSearch ? [webSearch] : []),
      ...(createMedia ? [createMedia] : []),
      ...(browser ? [useBrowserTool(browser)] : []),
      rememberTool(facts, workspace, savesLessons()),
      forgetTool(facts),
      useSkillTool(skills),
      searchConversationsTool(() => (store ? session : undefined)),
      // A task that nobody watches must not start others.
      ...(tasks.isPossible && !unattended ? [scheduleTaskTool(tasks)] : []),
    ];
    const allTools = (): Tool[] =>
      withoutClashes(
        [
          ...ownTools,
          // Its description names the agents, which plugins can add to.
          delegateTool(agents),
          ...servers.tools,
          ...host.plugins.flatMap((plugin) => plugin.tools),
        ],
        view,
      );
    const choice = new AgentChoice(
      agents,
      allTools(),
      () => session?.agentChanged(),
      Bun.env.AGENT?.trim().toLowerCase() || undefined,
    );
    const warm = connectionWarmer();
    typing = () => warm(choice.active.config);
    store = openStore(view);
    knowledge = openKnowledge(view);
    costs = openCosts(view);
    decisions = openDecisions(view);
    const current = new Session(store, (message) => view.problem(message));
    session = current;
    current.note = other?.note;
    if (unattended) current.usesWorkNotes = false;
    permissions.record = ({ call, ...decision }) =>
      decisions?.add({
        ...decision,
        folder: workspace,
        conversation: current.id,
        tool: call.name,
        summary: summarizeCall(call),
      });
    current.onDelete = (id) => decisions?.forgetCalls(id);
    const checks = new ProjectChecks(realpathSync(process.cwd()));

    /** From then on the plugins hear about each change to another one. */
    let isInConversation = false;
    const enterConversation = (): void => {
      const { id: conversation } = current;
      const count = () => current.conversation.messages.length;
      host.emit("conversationStart", { conversation, messages: count() });
      leaveConversation = (messages = count()) => {
        host.emit("conversationEnd", { conversation, messages });
        leaveConversation = () => undefined;
      };
    };

    /** Runs a command that may switch to another conversation. */
    const sessionCommand = (text: string): string | undefined => {
      const before = current.conversation;
      const { id } = current;
      const output = current.command(text);
      if (current.id !== id && isInConversation) {
        leaveConversation(before.messages.length);
        enterConversation();
      }
      const { messages } = current.conversation;
      if (current.conversation === before) return output;
      current.note ??= remote?.note;
      if (messages.length > 0) view.conversationOpened(messages);
      return output;
    };

    const listedModels = new ListedModels();
    const builtInCommands = listCommands({
      agents: () => choice.choices(),
      sessions: () => current.choices(),
      modes: () => permissions.choices(),
      models: (typed) => modelChoices(choice, listedModels.choices, typed),
      loadModels: () =>
        listedModels.load(
          Bun.env,
          choice.knownModels().map(({ value }) => value),
        ),
      settings: (typed) => settingChoices(choice, typed),
      valuesOf: (name, typed) => valueChoices(choice, name, typed),
      skills: () => skillChoices(skills),
      schedules: () => scheduleChoices(tasks),
      messages: () => current.messageChoices(),
    });
    const fixedCommands = (): Command[] => [
      ...builtInCommands,
      ...host.commands,
    ];
    const listAll = (): Command[] => {
      const fixed = fixedCommands();
      return [...fixed, ...skillCommands(skills, fixed)];
    };
    const isCommand = (name: string): boolean =>
      fixedCommands().some((command) => command.name === name);
    const loop = new MessageLoop(isCommand);
    // The session comes first: any other input ends picking from its list.
    const runCommand = (text: string): string | undefined =>
      sessionCommand(text) ??
      (text.toLowerCase() === "/usage"
        ? describeCosts(current.conversation.usage, choice.active.config, costs)
        : undefined) ??
      (text.toLowerCase() === "/help"
        ? helpText(listAll())
        : text.toLowerCase() === "/plugins"
          ? host.describe()
          : (choice.command(text) ??
            settingsCommand(text, choice) ??
            permissions.command(text) ??
            decisionsCommand(text, decisions, workspace) ??
            copyCommand(text, current.conversation.messages) ??
            memoryCommand(text) ??
            workCommand(text, current) ??
            mcpCommand(text, servers) ??
            knowledgeCommand(text, knowledge) ??
            loop.command(text)));

    const status = (): Status => {
      const { agent, config, tools } = choice.active;
      return {
        agent: agent.name,
        model: config.model,
        tools: tools.tools.length,
        mode: permissions.mode,
        settings: choice.changedModelSettings(),
        tokens: totalTokens(current.conversation.usage),
        cost: costText(current.conversation.usage),
        context: contextUse(
          current.conversation,
          historyLimits(
            config,
            promptChars(
              current.conversation.system ?? "",
              current.tools.view(tools, config).definitions,
            ),
          ),
        ),
      };
    };
    /** What the settings of the agent and the rules name, but no tool has. */
    const unmatchedNames = (): string[] => {
      const { unmatched } = choice.active;
      return [
        ...(unmatched.length > 0
          ? [`No tool matches: ${unmatched.join(", ")}`]
          : []),
        ...rules.unmatched(choice.toolNames),
      ];
    };

    /**
     * Loads all plugins again, with their agents, skills and servers. Whatever
     * can fail comes first, so that the harness never has half of them.
     */
    const reloadPlugins = async (): Promise<string[]> => {
      const inUse = host.plugins.map(({ name }) => name);
      const next = await loadPlugins(undefined, inUse);
      const nextAgents = await agentsWith(next.plugins).catch(
        async (error: unknown) => {
          await Promise.all(next.plugins.map(closePlugin));
          throw error;
        },
      );
      leaveConversation();
      await host.replace(next);
      enterConversation();
      ({ agents } = nextAgents);
      skills.setPlugins(host.plugins.flatMap((plugin) => plugin.skills));
      await servers.usePlugins(host.plugins);
      const otherAgent = choice.useAgents(agents, allTools());
      return [
        ...next.problems,
        ...nextAgents.problems,
        ...servers.pluginProblems,
        ...missingSkills(),
        ...(otherAgent ? [otherAgent] : []),
        ...unmatchedNames(),
      ];
    };

    view.open(listAll(), status, () => current.earlierMessages());
    for (const problem of unmatchedNames()) view.problem(problem);
    const waiting = waitingSkills(skills);
    if (waiting) view.note(waiting);
    // Not for scripts, which can run many times a day and where nobody sees it.
    const tidied = hasPerson && (await tidySkills(skills));
    if (tidied) {
      view.note(tidied);
      view.commandsChanged(listAll());
    }
    const told: Told = { since: Date.now(), runs: new Set() };
    /** Not in the middle of a reply: then it waits for the next time. */
    const tellAnswers = (): void => {
      if (turn || stopping) return;
      const answers = newAnswers(tasks, told);
      if (!answers) return;
      view.note(answers);
      view.commandsChanged(listAll());
    };
    // Each scheduled run tells the phone by itself.
    if (isAtTerminal) {
      tellAnswers();
      answersTimer = setInterval(() => {
        try {
          tellAnswers();
        } catch {
          // The files may be in use or the disk full. It is tried again.
        }
      }, ANSWERS_MS);
    }
    const opening = other ? undefined : openingCommand(process.argv.slice(2));
    if (opening) view.note(sessionCommand(opening) ?? "");
    isInConversation = true;
    enterConversation();

    /** Stopped for another message before any of it was kept. */
    let unanswered: UserText | undefined;
    /** What the user wrote as the answer to a question of a command. */
    let instead: UserText | undefined;
    while (!stopping) {
      const message =
        instead ??
        (await loop.next(
          (signal) => view.message(signal),
          (note) => view.note(note),
        ));
      instead = undefined;
      if (!message) break;
      const typed = message.text.trim();
      const isAddition = unanswered !== undefined && !typed.startsWith("/");
      const text = isAddition ? `${unanswered!.text}\n\n${typed}` : typed;
      const attachments = isAddition
        ? [...unanswered!.attachments, ...message.attachments]
        : message.attachments;
      unanswered = undefined;
      if (text === "") continue;
      if (text.toLowerCase() === "/exit") {
        view.note("Thanks for using the harness!");
        break;
      }
      const goal = goalIn(text);
      const focus = compactRequest(text);
      const lesson = learnRequest(text);
      const commandOutput =
        goal === ""
          ? "Say what to reach, for example: /goal all tests pass"
          : focus !== undefined ||
              lesson !== undefined ||
              isModelCheck(text) ||
              isUndo(text) ||
              isSkillChange(text) ||
              isMcpChange(text) ||
              isPluginChange(text) ||
              isScheduleCommand(text)
            ? undefined
            : (runCommand(text) ??
              (await checks.command(text)) ??
              (await backgroundCommand(text)) ??
              (await keysCommand(text)) ??
              (await skillsCommand(text, skills)));
      if (commandOutput !== undefined) {
        view.note(commandOutput);
        view.commandsChanged(listAll());
        continue;
      }
      if (goal && permissions.mode === "plan") {
        view.note(
          "Plan mode changes nothing, so it cannot reach a goal. Choose another mode first, with /mode.",
        );
        continue;
      }
      turn = new AbortController();
      if (isSkillChange(text)) {
        const { signal } = turn;
        view.note(await changeSkills(text, { skills, view, signal }));
        view.commandsChanged(listAll());
        turn = undefined;
        continue;
      }
      if (isMcpChange(text)) {
        const { signal } = turn;
        const said = await changeMcp(text, {
          servers,
          view,
          signal,
          openBrowser: isAtTerminal ? openBrowser : undefined,
        });
        choice.useTools(allTools());
        view.note(said);
        turn = undefined;
        continue;
      }
      if (isPluginChange(text)) {
        const { signal } = turn;
        view.note(
          await changePlugins(text, {
            root: userFolder(),
            host,
            view,
            signal,
            reload: reloadPlugins,
          }),
        );
        view.commandsChanged(listAll());
        turn = undefined;
        continue;
      }
      if (isScheduleCommand(text)) {
        const { signal } = turn;
        view.note(
          await scheduleCommand(text, { tasks, view, signal, isCommand }),
        );
        view.commandsChanged(listAll());
        turn = undefined;
        continue;
      }
      if (isUndo(text)) {
        const said = await undoLastMessage(
          current,
          openHistory,
          view,
          turn.signal,
        );
        if (said) instead = { text: said, attachments: [] };
        turn = undefined;
        continue;
      }
      const { length: kept } = current.conversation.messages;
      const work = startWork(
        choice,
        current,
        view,
        permissions,
        host,
        skills,
        openHistory,
        turn.signal,
        knowledge,
        checks,
        costs,
      );
      if (focus === undefined && lesson === undefined) current.typed.push(text);
      const problem = costLimitProblem(choice.active.config, costs);
      if (problem && choice.isNewWarning(problem)) view.problem(problem);
      view.workStarted(
        () => totalTokens(work.spending.total),
        () => costText(work.spending.total),
      );
      if (goal) {
        const isReached = await pursueGoal(goal, work, attachments);
        if (!isReached) unattended?.onGoalMissed();
      } else if (focus !== undefined) await compact(focus, work);
      else if (lesson !== undefined) await learn(lesson, work);
      else if (isModelCheck(text)) await checkActiveModel(work);
      else await answer({ text, attachments }, work);
      await finishWork(work);
      const isUnanswered =
        turn.signal.reason === ANSWER_NEXT &&
        current.conversation.messages.length === kept;
      if (isUnanswered) unanswered = { text, attachments };
      // Before a skill is written: that changes what has been learned. Also if
      // the user stopped the work, as they often do that to correct it.
      if (
        hasPerson &&
        !isUnanswered &&
        focus === undefined &&
        lesson === undefined
      )
        lessons = learnLessons(work, {
          signal: learning.signal,
          earlier: lessons,
        });
      // Not for scripts: there nobody sees what was learned.
      if (hasPerson && !turn.signal.aborted && permissions.mode !== "plan")
        void learnByItself(kept, { ...work, signal: learning.signal }).then(
          () => {
            if (!stopping) view.commandsChanged(listAll());
          },
        );
      if (lesson !== undefined) view.commandsChanged(listAll());
      const { aborted, reason } = turn.signal;
      turn = undefined;
      view.workEnded();
      const loopEnded = loop.handled(aborted && reason !== ANSWER_NEXT);
      if (loopEnded) view.note(loopEnded);
    }
    // What was corrected last must be known next time.
    if (!stopping) {
      const { promise: waited, resolve } = Promise.withResolvers<void>();
      const timer = setTimeout(resolve, MAX_LESSON_WAIT_MS);
      await Promise.race([lessons, waited]);
      clearTimeout(timer);
    }
  } finally {
    clearInterval(answersTimer);
    learning.abort();
    await view.close();
    await background.stopAll();
    browser?.close();
    // Not for scripts, which read what is printed.
    if (session?.savedId && isAtTerminal) showWayBack(session.savedId);
    store?.close();
    await history?.then((opened) => opened.close()).catch(() => undefined);
    knowledge?.close();
    costs?.close();
    decisions?.close();
    leaveConversation();
    await plugins?.close();
    await mcp?.close();
    await flushLogs();
  }
  return session?.savedId;
}
