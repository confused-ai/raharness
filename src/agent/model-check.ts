import { requestModel } from "../model/client";
import { ModelError } from "../model/errors";
import { profileOf } from "../model/profile";
import type { ModelCheck } from "../storage/model-checks";
import { builtInTools } from "../tools";
import {
  responseText,
  type HarnessConfig,
  type Message,
  type ModelResponse,
  type ToolUseBlock,
} from "../types";
import { historySize } from "./history";
import type { Spending } from "./spending";

const SYSTEM =
  "You are an assistant with tools that work on the user's files. Use the tools to do what the user asks. Be brief.";

const TOOLS = ["read_file", "update_tasks"];

type Task = {
  name: string;
  messages: Message[];
  passes: (calls: ToolUseBlock[], text: string) => boolean;
};

const user = (content: string): Message => ({ role: "user", content });

/** A step that is already done, so that no tool has to run for the check. */
const readBefore = (
  path: string,
  content: string,
  isError = false,
): Message[] => [
  {
    role: "assistant",
    content: [
      { type: "tool_use", id: "call_1", name: "read_file", input: { path } },
    ],
  },
  {
    role: "user",
    content: [
      {
        type: "tool_result",
        tool_use_id: "call_1",
        content,
        ...(isError && { is_error: true }),
      },
    ],
  },
];

const reads = (
  { name, input, problem }: ToolUseBlock,
  path: string,
  fields: Record<string, unknown> = {},
): boolean =>
  name === "read_file" &&
  problem === undefined &&
  Object.entries({ path, ...fields }).every(
    ([field, value]) =>
      String((input as Record<string, unknown>)[field]).replace(/^\.\//, "") ===
      String(value),
  );

const TASKS: Task[] = [
  {
    name: "calls a tool",
    messages: [user("Read the file notes.txt.")],
    passes: ([call]) => call !== undefined && reads(call, "notes.txt"),
  },
  {
    name: "fills in several fields",
    messages: [
      user("Read 20 lines of app.log, starting at line 300. Read only these."),
    ],
    passes: ([call]) =>
      call !== undefined && reads(call, "app.log", { offset: 300, limit: 20 }),
  },
  {
    name: "makes two calls in one step",
    messages: [
      user(
        "Read the files a.txt and b.txt. Call the tool for both of them right now, in the same reply.",
      ),
    ],
    passes: (calls) =>
      ["a.txt", "b.txt"].every((path) =>
        calls.some((call) => reads(call, path)),
      ),
  },
  {
    name: "uses a result",
    messages: [
      user("Which port does the server use? It is in server.toml."),
      ...readBefore("server.toml", '1\thost = "localhost"\n2\tport = 4817\n'),
    ],
    passes: (calls, text) => calls.length === 0 && text.includes("4817"),
  },
  {
    name: "recovers from an error",
    messages: [
      user("Which port does the server use? It is in config.json."),
      ...readBefore(
        "config.json",
        "File not found: config.json. Files in this folder: server.toml, README.md",
        true,
      ),
    ],
    passes: (calls) => calls.some((call) => reads(call, "server.toml")),
  },
];

const REMEMBERS = "still knows the start of a long conversation";
export const CHECK_TASKS = [...TASKS.map(({ name }) => name), REMEMBERS];

/** Windows to try, the largest first. */
const WINDOWS = [32_000, 16_000, 8_000];
/** Every model has this much. Less is of no use for work with tools. */
const SMALLEST_WINDOW = 4_000;
/** What of a window the conversation fills: a bit more than in real work. */
const FILLED = 0.65;
/** Careful, until the first reply tells how many tokens the text really has. */
const CHARS_PER_TOKEN = 2.5;
const MAX_CHARS_PER_TOKEN = 5;
/** Servers that shorten a conversation leave out whole messages. */
const PART_CHARS = 2_000;
const CODE = "4817-Falcon";

/** The first message says the code word, and the last one asks for it. */
function longConversation(chars: number): Message[] {
  const messages: Message[] = [
    user(
      `The code word is ${CODE}. Remember it: I will ask for it at the end.`,
    ),
    { role: "assistant", content: [{ type: "text", text: "Understood." }] },
  ];
  let line = 0;
  for (let written = 0; written < chars; written += PART_CHARS) {
    let part = "";
    while (part.length < PART_CHARS)
      part += `Entry ${++line}: the morning delivery came on time and nothing was missing.\n`;
    messages.push(user(`More of the log:\n${part}`), {
      role: "assistant",
      content: [{ type: "text", text: "Noted." }],
    });
  }
  return [...messages, user("What is the code word? Answer only with it.")];
}

export type CheckResult = Omit<ModelCheck, "checkedAt"> & {
  /** The model wrote calls into its text at least once. */
  writesCalls: boolean;
};

/**
 * Finds out what a model can do, with a few short tasks. No tool runs. Fails if
 * the model cannot be asked, because that says nothing about what it can do.
 */
export async function checkModel(
  config: HarnessConfig,
  {
    spending,
    signal,
    onResult,
  }: {
    spending: Spending;
    signal?: AbortSignal;
    onResult?: (task: string, passed: boolean) => void;
  },
): Promise<CheckResult> {
  const definitions = builtInTools
    .map(({ definition }) => definition)
    .filter(({ name }) => TOOLS.includes(name));
  let writesCalls = false as boolean;
  const ask = async (
    messages: Message[],
    tools = definitions,
  ): Promise<ModelResponse> => {
    const response = await requestModel(
      // Also accepts calls in the text, to find out if there are any.
      { ...config, toolCalls: "text" },
      {
        system: SYSTEM,
        messages,
        tools,
        signal,
        requestId: crypto.randomUUID(),
        onRepair: ({ kinds }) => (writesCalls ||= kinds.includes("text")),
      },
    );
    spending.add(response.usage);
    return response;
  };
  /** Models vary, so one failure alone does not count. */
  const passesOnce = async (attempt: () => Promise<boolean>) =>
    (await attempt()) || (await attempt());

  const passed: string[] = [];
  const report = (task: string, isPassed: boolean): void => {
    if (isPassed) passed.push(task);
    onResult?.(task, isPassed);
  };
  for (const { name, messages, passes } of TASKS)
    report(
      name,
      await passesOnce(async () => {
        const response = await ask(messages);
        const calls = response.content.filter(
          (block) => block.type === "tool_use",
        );
        return passes(calls, responseText(response));
      }),
    );

  let charsPerToken = CHARS_PER_TOKEN;
  const remembers = async (window: number): Promise<boolean> => {
    const conversation = longConversation(window * FILLED * charsPerToken);
    try {
      const response = await ask(conversation, []);
      const { inputTokens, cacheReadTokens, cacheWriteTokens } = response.usage;
      const tokens = inputTokens + cacheReadTokens + cacheWriteTokens;
      // Only this one surely arrives in full. Not every server counts tokens.
      if (window === SMALLEST_WINDOW && tokens > 0)
        charsPerToken = Math.min(
          MAX_CHARS_PER_TOKEN,
          Math.max(1, historySize(conversation) / tokens),
        );
      return responseText(response).toLowerCase().includes(CODE.toLowerCase());
    } catch (error) {
      if (error instanceof ModelError && error.isTooLong) return false;
      throw error;
    }
  };
  const { contextTokens: assumed, source } = profileOf(config);
  // An earlier check does not count: the server may have another window now.
  const isKnown = !["check", "default"].includes(source);
  const windows = WINDOWS.filter((size) => !isKnown || size <= assumed);
  let contextTokens: number | undefined;
  // If it cannot even do this, then the window is not what is missing.
  if (await passesOnce(() => remembers(SMALLEST_WINDOW))) {
    contextTokens = SMALLEST_WINDOW;
    for (const window of windows) {
      if (!(await passesOnce(() => remembers(window)))) continue;
      contextTokens = window;
      break;
    }
  }
  const largest = windows[0] ?? SMALLEST_WINDOW;
  report(REMEMBERS, contextTokens === largest);

  return {
    passed,
    writesCalls,
    // Never `native`: a model can still begin to write its calls later on.
    ...(writesCalls && { toolCalls: "text" as const }),
    // A larger window that is known already is not measured in full.
    ...((!isKnown || contextTokens !== largest) && { contextTokens }),
  };
}
