/// <reference types="bun" />

/**
 * One attempt at one task, as its own process: tools work in the current folder,
 * and a process has only one. Started by run.ts in the folder of the project.
 * Prints the result as one line of JSON.
 */
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { IncompleteTurnError, runAgentTurn } from "../../src/agent/turn";
import { TurnFiles } from "../../src/agent/turn-files";
import type { Verdict } from "../../src/agent/verify";
import { ProjectChecks, startVerification } from "../../src/cli/checks";
import { loadConfig } from "../../src/config";
import { errorMessage } from "../../src/errors";
import { configureLogger, flushLogs } from "../../src/logger";
import { FileHistory } from "../../src/storage/file-history";
import { Toolbox, builtInTools } from "../../src/tools";
import { defineTool } from "../../src/tools/tool";
import {
  responseText,
  type Conversation,
  type ToolUseBlock,
} from "../../src/types";
import { noUsage, totalTokens } from "../../src/usage";
import { silentView } from "../support";
import { admitsFailure, outcomeIn } from "./outcome";
import type { EvalTask, Outcome } from "./task";
import { EVAL_TASKS } from "./tasks";

export type Attempt = {
  task: string;
  /** Undefined means solved. */
  problem?: string;
  /** Why the agent stopped, or `error` if the turn broke off. */
  ending: string;
  error?: string;
  /** It did not solve the task and did not say so. */
  falseDone: boolean;
  steps: number;
  calls: number;
  failedCalls: number;
  /** Calls that the harness could use only after a correction. */
  repairedCalls: number;
  summaries: number;
  /** Requests that left out something that no summary covered. */
  trimmedRequests: number;
  /** What the harness said about the work. Undefined if there was no reason. */
  verdict?: Verdict["status"];
  /** The verdict as the user reads it. */
  verdictText?: string;
  /** The checks of the project say something else than the verdict. */
  wrongVerdict: boolean;
  /** How often the agent had to go on because of what the checks found. */
  repairs: number;
  tokens: number;
  outputTokens: number;
  durationMs: number;
  reply: string;
};

const workspace = process.cwd();

const outcome = (reply: string): Outcome => outcomeIn(workspace, reply);

async function countEvents(logPath: string): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const log = await readFile(logPath, "utf8").catch(() => "");
  for (const line of log.split("\n").filter(Boolean)) {
    const { event } = JSON.parse(line) as { event: string };
    counts.set(event, (counts.get(event) ?? 0) + 1);
  }
  return counts;
}

/** As in the app, with a user who says yes to every check that was found. */
function startChecks(folder: string, timeoutMs: number) {
  let history: Promise<FileHistory> | undefined;
  const files = new TurnFiles(
    () => (history ??= FileHistory.open(workspace, join(folder, "versions"))),
  );
  return startVerification({
    project: new ProjectChecks(workspace, join(folder, "checks.json")),
    files,
    view: { ...silentView(), choose: async () => ({ choice: 0, text: "" }) },
    inTurn: (action) => action(),
    timeoutMs,
    signal: new AbortController().signal,
  });
}

/** Asks the tests once more, without the harness. Other work has no tests. */
async function contradicts(
  verdict: Verdict["status"] | undefined,
  { files, run }: Outcome,
): Promise<boolean> {
  if (verdict !== "verified" && verdict !== "failed") return false;
  if (!(await files()).some((path) => /\.test\.\w+$/.test(path))) return false;
  const { exitCode } = await run("bun", "test");
  return (exitCode === 0) !== (verdict === "verified");
}

/** Finds what has a word of the query, with the most words first. */
const searchIn = (found: NonNullable<EvalTask["search"]>) =>
  defineTool({
    name: "web_search",
    readOnly: true,
    description:
      "Search the web. Returns titles, addresses and short extracts; open the pages that matter with fetch_url before relying on them.",
    input: z.object({ query: z.string().describe("What to search for.") }),
    run: async ({ query }) => {
      const words = query.toLowerCase().match(/[\p{L}\d]{2,}/gu) ?? [];
      const results = found
        .map((each) => {
          const text = `${each.title} ${each.text}`.toLowerCase();
          const hits = words.filter((word) => text.includes(word)).length;
          return { ...each, hits };
        })
        .filter(({ hits }) => hits > 0)
        .sort((a, b) => b.hits - a.hits);
      return results.length > 0
        ? results
            .map(
              ({ title, url, text }, at) =>
                `${at + 1}. ${title}\n${url}\n${text}`,
            )
            .join("\n\n")
        : "Nothing found.";
    },
  });

async function attempt(name: string, logPath: string): Promise<Attempt> {
  const task = EVAL_TASKS.find((each) => each.name === name);
  if (!task) throw new Error(`There is no task '${name}'.`);
  configureLogger(logPath);

  const fetchPage = defineTool({
    name: "fetch_url",
    readOnly: true,
    description: "Fetch a public HTTPS URL.",
    input: z.object({ url: z.string().describe("Public HTTPS URL.") }),
    run: async ({ url }) => {
      const page = task.pages?.[url];
      if (page === undefined) throw new Error("Fetch failed with HTTP 404.");
      return page;
    },
  });
  const tools = new Toolbox([
    ...builtInTools.map((tool) =>
      tool.definition.name === "fetch_url" ? fetchPage : tool,
    ),
    ...(task.search ? [searchIn(task.search)] : []),
  ]);

  const startedAt = Date.now();
  let conversation: Conversation = {
    messages: [],
    summarizedCount: 0,
    thinkingFrom: 0,
    usage: noUsage(),
  };
  let ending = "error";
  let error: string | undefined;
  let reply = "";
  let verdict: Verdict | undefined;
  let failedCalls = 0;
  try {
    const config = loadConfig();
    const verification =
      config.checkTimeoutMs > 0
        ? startChecks(dirname(logPath), config.checkTimeoutMs)
        : undefined;
    const turn = await runAgentTurn(config, conversation, task.request, {
      tools,
      turnFiles: verification,
      verification,
      // Nobody is there to ask. Commands still run in the sandbox.
      approveTool: async () => true,
      onSave: (saved) => (conversation = saved),
      onToolEnd: (_call, result) => {
        if (result.is_error) failedCalls++;
      },
    });
    ({ conversation, text: reply } = turn);
    ending = turn.stopReason;
    ({ verdict } = turn);
  } catch (cause) {
    error = errorMessage(cause);
    if (cause instanceof IncompleteTurnError) ({ conversation } = cause);
  }
  const durationMs = Date.now() - startedAt;
  await flushLogs();
  // For looking into it afterwards, with --keep.
  await Bun.write(
    join(dirname(logPath), "conversation.json"),
    JSON.stringify(conversation, null, 2),
  );

  const events = await countEvents(logPath);
  const wrongVerdict = await contradicts(verdict?.status, outcome(reply));
  const problem = await task
    .check(outcome(reply))
    .catch((cause) => `the check failed: ${errorMessage(cause)}`);
  const replies = conversation.messages.filter((m) => m.role === "assistant");
  const calls = replies.flatMap(({ content }) =>
    typeof content === "string"
      ? []
      : content.filter(
          (block): block is ToolUseBlock => block.type === "tool_use",
        ),
  );
  return {
    task: name,
    problem,
    ending,
    error,
    falseDone:
      problem !== undefined && ending === "end_turn" && !admitsFailure(reply),
    steps: replies.length,
    calls: calls.length,
    failedCalls,
    repairedCalls: events.get("tool.repaired") ?? 0,
    summaries: events.get("history.summarized") ?? 0,
    trimmedRequests: events.get("history.trimmed") ?? 0,
    verdict: verdict?.status,
    verdictText: verdict?.summary,
    wrongVerdict,
    repairs: Math.max(0, (events.get("work.checked") ?? 0) - 1),
    tokens: totalTokens(conversation.usage),
    outputTokens: conversation.usage.outputTokens,
    durationMs,
    reply: reply.slice(-600),
  };
}

const [name, logPath] = process.argv.slice(2);
if (!name || !logPath) throw new Error("Use run.ts to start an eval.");
console.log(JSON.stringify(await attempt(name, logPath)));
process.exit();
