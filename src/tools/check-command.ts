import { z } from "zod";
import { background, isRunning, runningTime } from "./background";
import { MAX_TOOL_OUTPUT_CHARS } from "./output";
import { outputText } from "./shell";
import { defineTool, flag, positiveInteger } from "./tool";

const MAX_WAIT_SECONDS = 300;

export const checkCommand = defineTool({
  name: "check_command",
  description:
    "See whether a background command still runs and what it printed since the last time, wait for its end, or stop it.",
  input: z.object({
    id: positiveInteger("Its number, from run_command."),
    wait_seconds: positiveInteger(
      `Wait for its end up to this long, at most ${MAX_WAIT_SECONDS}. Default: do not wait.`,
    ).optional(),
    stop: flag("Stop it.").optional(),
  }),
  volatile: true,
  run: async (
    { id, wait_seconds, stop },
    { signal, maxOutputChars = MAX_TOOL_OUTPUT_CHARS },
  ) => {
    const command = background.get(id);
    if (stop) await background.stop(command);
    else if (wait_seconds)
      await background.waitForEnd(
        command,
        Math.min(wait_seconds, MAX_WAIT_SECONDS) * 1_000,
        signal,
      );
    signal?.throwIfAborted();
    // Before the output is taken: what is printed later comes the next time.
    const goesOn = isRunning(command);
    const output = await outputText(command.shell.takeOutput(), maxOutputChars);
    if (!goesOn) background.forget(command);
    const state = goesOn
      ? // With the time, waiting for a slow job is not the same call again.
        `still running, for ${runningTime(command)}`
      : stop
        ? "stopped"
        : `exit code: ${command.exitCode}`;
    const notes = goesOn ? [] : (await command.shell.ended).notes;
    return [state, ...notes, output].join("\n");
  },
});
