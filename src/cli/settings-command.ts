import { errorMessage } from "../errors";
import {
  isSettingName,
  SETTING_NAMES,
  settingInfo,
  type SettingName,
} from "../settings";
import type { AgentChoice } from "./agent-choice";
import type { Choice } from "./commands";
import { describeStatus } from "./view";

const DEFAULT = "default";
/** Settings with a command of their own. */
const SHORTCUTS = ["effort", "temperature"] as const;

function describeSetting(choice: AgentChoice, name: SettingName): string {
  const { value, source } = choice.setting(name);
  const { fallback } = settingInfo(name).range ?? {};
  return value === undefined
    ? `${fallback ?? DEFAULT}`
    : `${value} (${source})`;
}

function listSettings(choice: AgentChoice): string {
  const rows = SETTING_NAMES.map((name) => [
    name,
    describeSetting(choice, name),
    settingInfo(name).about,
  ]);
  const widths = [0, 1].map(
    (column) => Math.max(...rows.map((row) => row[column].length)) + 2,
  );
  return [
    ...rows.map(
      ([name, value, about]) =>
        name.padEnd(widths[0]) + value.padEnd(widths[1]) + about,
    ),
    "",
    "Change one until you quit: /settings temperature 0.3. Undo: /settings temperature default, or /settings reset. To keep it, set it in .env (TEMPERATURE=0.3).",
  ].join("\n");
}

function changeSetting(
  choice: AgentChoice,
  name: SettingName,
  value: string,
): string {
  if (!value) return `${name}: ${describeSetting(choice, name)}`;
  const isReset = value.toLowerCase() === DEFAULT;
  choice.change({ [name]: isReset ? undefined : value });
  return `${name} is now ${describeSetting(choice, name)}.`;
}

function settings(choice: AgentChoice, argument: string): string {
  if (!argument) return listSettings(choice);
  if (argument.toLowerCase() === "reset") {
    choice.resetSettings();
    return "All settings are back to those of the environment and the agent.";
  }
  const [, word, value] = /^(\S+)\s*(.*)$/s.exec(argument)!;
  const name = word.toLowerCase();
  if (!isSettingName(name))
    return `There is no setting '${name}'. Use one of: ${SETTING_NAMES.join(", ")}.`;
  return changeSetting(choice, name, value);
}

function model(choice: AgentChoice, argument: string): string {
  if (argument)
    choice.useModel(argument.toLowerCase() === DEFAULT ? undefined : argument);
  const { agent, config, tools } = choice.active;
  return describeStatus({
    agent: agent.name,
    model: `${config.provider}:${config.model}`,
    tools: tools.tools.length,
  });
}

/** Runs /model, /settings, /effort or /temperature; undefined for other input. */
export function settingsCommand(
  input: string,
  choice: AgentChoice,
): string | undefined {
  const [, name, argument] = /^\/(\S+)\s*(.*)$/s.exec(input) ?? [];
  const command = name?.toLowerCase();
  const shortcut = SHORTCUTS.find((each) => each === command);
  try {
    if (command === "model") return model(choice, argument);
    if (command === "settings") return settings(choice, argument);
    if (shortcut) return changeSetting(choice, shortcut, argument);
  } catch (error) {
    return errorMessage(error);
  }
  return undefined;
}

/** What was typed comes first, so that Enter never picks something else. */
function withTyped(choices: Choice[], typed: string): Choice[] {
  if (!typed || choices.some(({ value }) => value === typed)) return choices;
  return [{ value: typed, description: "use this" }, ...choices];
}

/** The models in the settings come first, then the listed ones of the services. */
export function modelChoices(
  choice: AgentChoice,
  listed: Choice[],
  typed: string,
): Choice[] {
  const known = choice.knownModels();
  const names = new Set(known.map(({ value }) => value));
  return withTyped(
    [
      ...known,
      { value: DEFAULT, description: "the one in the settings" },
      { value: "check", description: "find out what this model can do" },
      ...listed.filter(({ value }) => !names.has(value)),
    ],
    typed,
  );
}

export function valueChoices(
  choice: AgentChoice,
  name: SettingName,
  typed: string,
): Choice[] {
  const { suggestions, range, about } = settingInfo(name);
  const { value: current } = choice.setting(name);
  const values = suggestions.map((value) => ({
    value,
    description: value === current ? "(current)" : "",
  }));
  const all = [
    ...values,
    { value: DEFAULT, description: `${range?.fallback ?? about}` },
  ];
  // Effort has a fixed list, so there is nothing else to type.
  return name === "effort" ? all : withTyped(all, typed);
}

/** First the settings with their values, then the values of the chosen one. */
export function settingChoices(choice: AgentChoice, typed: string): Choice[] {
  const [, word, value] = /^(\S+)\s+(.*)$/s.exec(typed) ?? [];
  const name = word?.toLowerCase();
  if (name && isSettingName(name))
    return valueChoices(choice, name, value).map((each) => ({
      ...each,
      label: each.value,
      value: `${name} ${each.value}`,
    }));
  return [
    ...SETTING_NAMES.map((name) => ({
      value: name,
      description: `${describeSetting(choice, name)} - ${settingInfo(name).about}`,
      continues: true,
    })),
    { value: "reset", description: "undo all changes of this session" },
  ];
}
