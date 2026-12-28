import type { SettingName } from "../settings";

export type Choice = {
  /** The argument when this is chosen. */
  value: string;
  description: string;
  /** What the menu shows. Default: the value. */
  label?: string;
  /** More has to follow, so choosing it does not run the command yet. */
  continues?: boolean;
};

/** A slash command, as shown by /help and by the command menu. */
export type Command = {
  name: string;
  /** What to write after the name; in brackets if it can be left out. */
  argument?: string;
  description: string;
  /** What the argument can be, given what is typed of it. */
  choices?: (typed: string) => Choice[];
  /** Finds more choices, once this command is typed. */
  load?: () => Promise<void>;
  /** Cannot be undone, so choosing from the list does not run it yet. */
  careful?: boolean;
};

export type CommandChoices = {
  agents: () => Choice[];
  sessions: () => Choice[];
  modes: () => Choice[];
  models: (typed: string) => Choice[];
  /** Asks the services of the user which models they have. */
  loadModels: () => Promise<void>;
  settings: (typed: string) => Choice[];
  /** The tasks that run by themselves. */
  schedules: () => Choice[];
  /** The user's messages in this conversation. */
  messages: () => Choice[];
  valuesOf: (name: SettingName, typed: string) => Choice[];
  skills: () => Choice[];
};

const CHECK_CHOICES: Choice[] = [
  { value: "show", description: "what runs here, and what was found" },
  { value: "on", description: "run what was found" },
  { value: "off", description: "run nothing in this project" },
  { value: "test", description: "set the command for tests", continues: true },
  { value: "typecheck", description: "or for types", continues: true },
  { value: "lint", description: "or for the linter", continues: true },
  { value: "reset", description: "forget it, and be asked again" },
];

const DECISION_CHOICES: Choice[] = [
  { value: "refused", description: "only what did not run" },
  { value: "all", description: "more of them, from every folder" },
];

const PLUGIN_CHOICES: Choice[] = [
  {
    value: "add",
    description: "owner/repository, or a folder",
    continues: true,
  },
  { value: "remove", description: "one of them, by its name", continues: true },
  { value: "reload", description: "after a change to one or its settings" },
];

export const listCommands = ({
  agents,
  sessions,
  modes,
  models,
  loadModels,
  settings,
  valuesOf,
  skills,
  schedules,
  messages,
}: CommandChoices): Command[] => [
  { name: "/help", description: "show the commands" },
  { name: "/new", description: "start a new conversation (also /clear)" },
  {
    name: "/resume",
    argument: "[n]",
    description: "continue the latest one, or number n from /sessions",
    choices: sessions,
  },
  {
    name: "/sessions",
    description:
      "list this folder's latest conversations (/sessions all: every one)",
  },
  {
    name: "/search",
    argument: "words",
    description: "find earlier conversations in which something was written",
  },
  {
    name: "/delete",
    argument: "n",
    description: "delete number n from /sessions",
    choices: sessions,
    careful: true,
  },
  {
    name: "/fork",
    argument: "[n]",
    description:
      "go on in a copy of this conversation, or in one that ends before your message n",
    choices: messages,
  },
  {
    name: "/compact",
    argument: "[what matters]",
    description:
      "summarize the conversation now, to make room; say what to keep in detail",
  },
  {
    name: "/undo",
    description:
      "take back your last message and what it changed in files, except by background commands afterwards",
  },
  {
    name: "/checks",
    argument: "[on|off]",
    description: "what checks the work in this project, such as its tests",
    choices: () => CHECK_CHOICES,
  },
  {
    name: "/goal",
    argument: "text",
    description:
      "work until an independent check finds that the goal is reached",
  },
  {
    name: "/agent",
    argument: "name",
    description: "switch to another agent; the conversation goes on",
    choices: agents,
  },
  { name: "/agents", description: "list the agents" },
  {
    name: "/mode",
    argument: "[name]",
    description: "what runs without asking: manual, plan, edits or auto",
    choices: modes,
  },
  {
    name: "/permissions",
    description: "show the rules for what may run",
  },
  {
    name: "/decisions",
    argument: "[refused] [all]",
    description: "show what was allowed and refused here, and who decided",
    choices: () => DECISION_CHOICES,
  },
  {
    name: "/model",
    argument: "[name]",
    description:
      "use another model, for example openai:<model>, or check this one",
    choices: models,
    load: loadModels,
  },
  { name: "/keys", description: "show which API keys are set" },
  {
    name: "/effort",
    argument: "[level]",
    description: "how much the model thinks",
    choices: (typed) => valuesOf("effort", typed),
  },
  {
    name: "/temperature",
    argument: "[number]",
    description: "how varied the answers are",
    choices: (typed) => valuesOf("temperature", typed),
  },
  {
    name: "/settings",
    argument: "[name] [value]",
    description: "fine-tune the model and the limits",
    choices: settings,
  },
  { name: "/copy", description: "copy the last reply to the clipboard" },
  { name: "/tools", description: "list the tools of the current agent" },
  {
    name: "/plugins",
    argument: "[add|remove|reload] [name]",
    description:
      "list the plugins and what they add; add one from GitHub or a folder, remove one, or load them again after a change",
    choices: () => PLUGIN_CHOICES,
  },
  {
    name: "/mcp",
    argument: "[add|login|logout|remove|refresh] [name]",
    description:
      "connect services: add one by its address, sign in to it, or list them",
  },
  {
    name: "/memory",
    argument: "[work]",
    description:
      "show what the assistant remembers, everywhere and in this folder; with work, its notes on earlier work here",
  },
  {
    name: "/skills",
    argument: "[name]",
    description:
      "list the skills or show one; allow or forbid those of this project",
    choices: skills,
  },
  {
    name: "/learn",
    argument: "[what]",
    description:
      "write a skill from this conversation, for the next time; you see it before it is saved",
  },
  {
    name: "/skill",
    argument: "name [text]",
    description: "start a skill, also one with the name of a command",
  },
  {
    name: "/knowledge",
    description: "list the results that agents here use again, or clear them",
  },
  {
    name: "/loop",
    argument: "[time] [text]",
    description:
      "send a message again and again, for example /loop 10m check the build",
  },
  {
    name: "/schedule",
    argument: "[time] [task]",
    description:
      "have a task done by itself, also when this is closed, for example /schedule every day at 8:00 summarize the news; or show the tasks",
    choices: schedules,
  },
  {
    name: "/background",
    description:
      "list the commands that run in the background; stop 1 stops number 1",
  },
  {
    name: "/usage",
    description:
      "show the tokens used by this conversation, and what they cost",
  },
  { name: "/exit", description: "quit" },
];

export function helpText(commands: Command[]): string {
  const usages = commands.map(({ name, argument }) =>
    argument ? `${name} ${argument}` : name,
  );
  const width = Math.max(...usages.map(({ length }) => length)) + 3;
  return commands
    .map(({ description }, index) => usages[index].padEnd(width) + description)
    .join("\n");
}
