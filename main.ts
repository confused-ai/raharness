/// <reference types="bun" />

import "./src/environment";
import { errorMessage } from "./src/errors";
import {
  GATE_HELPER,
  SCHEDULED,
  SEARCH_WORKER,
  VERSION,
} from "./src/installed";

const HELP = `Usage: raharness [options]
       raharness run [--edits] <task>      do one task, print the answer and end
       raharness setup [provider]          add your own API key, and choose a model
       raharness phone                     go on from your phone, with Telegram
       raharness phone remove              disconnect the phone
       raharness keys                      show which keys are set
       raharness keys remove <provider>    delete one

  --continue      go on with the last conversation in this folder
  --resume [id]   choose a saved conversation, or open the one with this id
  --plain         simple prompts instead of the full interface
  --json          one JSON event per line, for other programs
  --version       show the version
  --help          show this help

Settings are read from the environment and from ~/.raharness/.env.`;

/** Without a key there is nothing to start, so a new user is asked for one. */
async function setUpFirst(): Promise<void> {
  const { connectionProblem, MissingSetting } = await import("./src/config");
  const problem = connectionProblem(Bun.env);
  // With --json, another program reads the output.
  const canAsk =
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    !process.argv.includes("--json");
  if (!(problem instanceof MissingSetting) || !canAsk) return;
  console.log(
    Bun.env.AI_MODEL
      ? `${problem.variable} is missing for ${Bun.env.AI_MODEL}.\n`
      : "Welcome! To start, add your own API key. Ctrl-C stops.\n",
  );
  await (await import("./src/cli/setup")).runSetup();
}

/** Only what was asked for is loaded: the interface takes a moment. */
async function run(args: string[]): Promise<void> {
  if (args[0] === SEARCH_WORKER)
    return (await import("./src/tools/search-worker")).runSearchWorker();
  if (args[0] === GATE_HELPER)
    process.exit(
      await (
        await import("./src/sandbox/gate-helper")
      ).runBesideGate(args.slice(1)),
    );
  if (args[0] === SCHEDULED)
    return (await import("./src/cli/scheduled-run")).runScheduled(args[1]);
  // Its task may contain any word, so the options below are not looked for.
  if (args[0] === "run")
    return (await import("./src/cli/one-shot")).runOnce(args.slice(1));
  if (args.includes("--version")) return console.log(VERSION);
  if (args.includes("--help")) return console.log(HELP);
  if (args[0] === "setup")
    return (await import("./src/cli/setup")).runSetup(args[1]);
  if (args[0] === "keys")
    return (await import("./src/cli/keys-command")).runKeys(args.slice(1));
  if (args[0] === "phone")
    return (await import("./src/cli/phone-command")).runPhone(
      args.slice(1),
      setUpFirst,
    );
  await setUpFirst();
  await (await import("./src/cli/app")).runCli();
}

await run(process.argv.slice(2)).catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
// Something that a plugin left running must not keep the harness open.
setTimeout(() => process.exit(), 1_000).unref();
