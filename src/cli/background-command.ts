import {
  background,
  describeCommand,
  isRunning,
  type BackgroundCommands,
} from "../tools/background";

/** Lists or stops commands in the background. Undefined for other input. */
export async function backgroundCommand(
  input: string,
  commands: BackgroundCommands = background,
): Promise<string | undefined> {
  const [name, action, number, ...rest] = input
    .trim()
    .toLowerCase()
    .split(/\s+/);
  if (name !== "/background") return undefined;
  if (!action) {
    const list = commands.list().map(describeCommand);
    return list.length === 0
      ? "No commands run in the background."
      : [...list, "/background stop 1 stops number 1."].join("\n");
  }
  const id = Number(number);
  if (action !== "stop" || !Number.isInteger(id) || rest.length > 0)
    return "Use /background to list, or /background stop and a number.";
  const command = commands.list().find((each) => each.id === id);
  if (!command) return `There is no background command ${id}.`;
  if (!isRunning(command)) return `Command ${id} has ended already.`;
  await commands.stop(command);
  // It stays in the list, so that the agent learns of its end.
  return `Stopped command ${id}.`;
}
