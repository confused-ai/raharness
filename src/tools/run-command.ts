import { z } from "zod";
import { keysForSites, readSiteKeys, SITE, SITE_HINT } from "../gate/site-keys";
import { NO_SITES_HERE } from "../sandbox/linux";
import type { Skill } from "../skills/load";
import { background, isRunning } from "./background";
import { savedOutputExists } from "./command-output";
import { MAX_TOOL_OUTPUT_CHARS } from "./output";
import { isRepeatable, sameCommand } from "./repeatable";
import { PASSED_ON, outputText, runShell, type ShellOptions } from "./shell";
import { defineTool, flag, nonEmptyText, type ToolContext } from "./tool";

/** Other things than files can change too, such as the programs that are installed. */
const REUSE_MS = 10 * 60_000;

const MAX_SITES = 10;

const SANDBOX =
  "writes only in the workspace, home folder and secret files such as .env hidden, git hooks and config read-only. Text in the output that looks like a secret is hidden.";

async function run(
  command: string,
  { timeoutMs, signal, maxOutputChars = MAX_TOOL_OUTPUT_CHARS }: ToolContext,
  options: ShellOptions,
): Promise<string> {
  const result = await runShell(command, { ...options, timeoutMs, signal });
  const { how, exitCode, notes } = result;
  if (how === "stopped") throw new Error("Command cancelled by user.");
  return [
    how === "timed out"
      ? `timed out after ${timeoutMs} ms (exit code ${exitCode}). For a command that takes longer, set background to true.`
      : `exit code: ${exitCode}`,
    ...notes,
    await outputText(result, maxOutputChars),
  ].join("\n");
}

async function runInBackground(
  command: string,
  { signal, maxOutputChars = MAX_TOOL_OUTPUT_CHARS }: ToolContext,
  options: ShellOptions,
): Promise<string> {
  if (options.localhost && process.platform === "linux")
    throw new Error(
      "On Linux each command has its own localhost, so no other command could reach this one. Start the server and use it in one command, without background, such as: server & sleep 2; curl …",
    );
  const started = await background.start(command, options, signal);
  const goesOn = isRunning(started);
  const output = await outputText(started.shell.takeOutput(), maxOutputChars);
  if (goesOn)
    return `Runs in the background as command ${started.id}. Use check_command to see more of its output, to wait for its end, or to stop it.\n${output}`;
  background.forget(started);
  const { notes } = await started.shell.ended;
  return [`exit code: ${started.exitCode}`, ...notes, output].join("\n");
}

/** The skills whose files a command uses. */
type UsedSkills = {
  usedBy: (command: string) => Skill[];
  /** Throws if one is not as it was when it was loaded. */
  check: (skills: Skill[]) => Promise<void>;
};
const NO_SKILLS: UsedSkills = {
  usedBy: () => [],
  check: async () => undefined,
};

/** What the user has to know before a command may use the internet. */
function aboutSites(sites: string[]): string {
  const keys = keysForSites(sites).map(
    (key) =>
      `It can use your key ${key.name} at ${key.sites.filter((site) => sites.includes(site)).join(", ")}, so it can do there what the key allows, but it cannot see the key.`,
  );
  return [
    `Can reach these sites and send them any file that it can read: ${sites.join(", ")}.`,
    ...keys,
  ].join(" ");
}

/** Without the keys themselves, of course. */
function describeSiteKeys(): string {
  const keys = readSiteKeys().map(
    ({ name, sites }) => `${name} (${sites.join(", ")})`,
  );
  return keys.length > 0
    ? ` The user has keys for some: ${keys.join("; ")}. With such a site in \`sites\`, the variable of that name holds a stand-in, which becomes the key only in requests to that site. Use it like the key, in a header or an address.`
    : "";
}

export const runCommandTool = (skills = NO_SKILLS) =>
  defineTool({
    name: "run_command",
    description: `Run an approved shell command in the workspace sandbox. There is no internet except for the \`sites\` that you name, filesystem writes stay in the workspace, and secret files such as .env cannot be read. Processes still running when the command ends are stopped. Of a long output you get the first and the last lines, and the path of a file with all of it. With \`background\`, for servers and long jobs, it goes on until it is stopped or the harness ends; /undo does not cover files that it changes after your reply.${describeSiteKeys()}`,
    input: z.object({
      command: nonEmptyText("Shell command."),
      description: z
        .string()
        .optional()
        .describe(
          'What the command does, in 3 to 8 plain words, such as "Run the tests". Shown to the user.',
        ),
      background: flag("Do not wait for its end.").optional(),
      localhost: flag(
        "Needed to open or reach ports of this computer. Let servers listen on 127.0.0.1 only.",
      ).optional(),
      sites: z
        .array(z.string().regex(SITE, SITE_HINT))
        .max(MAX_SITES)
        .optional()
        .describe(
          'Only if the command needs the internet: the full names of all sites that it has to reach over HTTPS, such as ["registry.npmjs.org"]. The user is asked. It goes through a proxy that is set in the environment, so ssh does not work.',
        ),
    }),
    volatile: true,
    effect: () => ({ kind: "run-command" }),
    approvalReason: ({
      command,
      background: inBackground,
      localhost,
      sites = [],
    }) => {
      if (sites.length > 0 && process.platform === "linux")
        throw new Error(NO_SITES_HERE);
      const internet = sites.length > 0 ? "no other internet" : "no internet";
      return [
        inBackground &&
          "Goes on in the background until it is stopped or the harness ends.",
        sites.length > 0 && aboutSites(sites),
        localhost
          ? `Can reach every program that listens on this computer, such as databases, and open ports. A server that listens on more than 127.0.0.1 may be open to your whole network. Otherwise it runs in the OS sandbox: ${internet}, ${SANDBOX}`
          : `Runs in the OS sandbox: ${sites.length > 0 ? internet : "no network"}, ${SANDBOX}`,
        ...skills
          .usedBy(command)
          .map(({ name }) => `It can read the files of the skill ${name}.`),
      ]
        .filter(Boolean)
        .join(" ");
    },
    reuse: ({ command, background: inBackground, localhost, sites }) =>
      !inBackground && !localhost && !sites?.length && isRepeatable(command)
        ? {
            intent: sameCommand(command),
            scope: "workspace",
            dependsOn: "workspace",
            maxAgeMs: REUSE_MS,
            conditions: JSON.stringify(
              ["PATH", ...PASSED_ON].map((name) => Bun.env[name]),
            ),
            isUsable: async (output) =>
              output.startsWith("exit code: 0\n") &&
              (await savedOutputExists(output)),
          }
        : undefined,
    run: async (
      { command, background: inBackground, localhost, sites },
      context,
    ) => {
      const used = skills.usedBy(command);
      await skills.check(used);
      const readable = used.map(({ folder }) => folder);
      const options = { localhost, sites, readable };
      return inBackground
        ? runInBackground(command, context, options)
        : run(command, context, { ...options, onOutput: context.onOutput });
    },
  });

export const runCommand = runCommandTool();
