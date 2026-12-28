/// <reference types="bun" />

/** How each harness is started for one task, as it is after a fresh install. */
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export type Start = {
  request: string;
  /** Speaks Anthropic's protocol, without `/v1`. */
  address: string;
  model: string;
  /** An empty home folder, so that nothing of the user counts for one of them. */
  home: string;
};

export type Launch = {
  command: string[];
  env?: Record<string, string>;
  /** Written into the home folder before the start. */
  homeFiles?: Record<string, string>;
};

export type Answer = {
  reply: string;
  /** The harness itself says that it did not work. */
  gaveUp: boolean;
};

export type Rival = {
  name: string;
  version: () => Promise<string>;
  launch: (start: Start) => Launch;
  answer: (stdout: string, exitCode: number) => Answer;
  /** Raharness has its own sandbox, and one cannot run in another. */
  hasOwnSandbox?: boolean;
};

const versionOf = async (command: string): Promise<string> =>
  (await Bun.$`${command} --version`.quiet().text()).trim();

type TextPart = { messageID: string; text: string };

const NO_KEY = "the-meter-has-the-key";

/** The lines that are JSON objects. */
function events(stdout: string): Record<string, unknown>[] {
  return stdout
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as Record<string, unknown>];
      } catch {
        return [];
      }
    });
}

export const RIVALS: Rival[] = [
  {
    name: "raharness",
    hasOwnSandbox: true,
    version: async () =>
      (
        await Bun.$`git -C ${import.meta.dir} rev-parse --short HEAD`.text()
      ).trim() + " with changes",
    launch: ({ request, address, model }) => ({
      command: [
        process.execPath,
        resolve(import.meta.dir, "raharness-attempt.ts"),
        request,
      ],
      env: {
        AI_MODEL: `anthropic:${model}`,
        BASE_URL: address,
        AUTH_TOKEN: NO_KEY,
      },
    }),
    answer: (stdout, exitCode) => ({
      reply: stdout.trim(),
      gaveUp: exitCode !== 0,
    }),
  },
  {
    name: "claude-code",
    version: () => versionOf("claude"),
    launch: ({ request, address, model }) => ({
      command: [
        "claude",
        "-p",
        request,
        "--model",
        model,
        "--output-format",
        "json",
        "--permission-mode",
        "bypassPermissions",
      ],
      env: {
        ANTHROPIC_BASE_URL: address,
        ANTHROPIC_API_KEY: NO_KEY,
        // Its small jobs in the background go to the same model.
        ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        DISABLE_AUTOUPDATER: "1",
      },
    }),
    answer: (stdout, exitCode) => {
      const last = events(stdout).at(-1);
      return {
        reply: typeof last?.result === "string" ? last.result : "",
        gaveUp: exitCode !== 0 || last?.is_error !== false,
      };
    },
  },
  {
    name: "opencode",
    version: () => versionOf(join(homedir(), ".opencode/bin/opencode")),
    launch: ({ request, address, model }) => ({
      command: [
        join(homedir(), ".opencode/bin/opencode"),
        "run",
        "--standalone",
        "--auto",
        "--format",
        "json",
        "--model",
        "anthropic/bench",
        request,
      ],
      env: {
        OPENCODE_DISABLE_AUTOUPDATE: "1",
        OPENCODE_DISABLE_MODELS_FETCH: "1",
      },
      homeFiles: {
        ".config/opencode/opencode.json": JSON.stringify({
          $schema: "https://opencode.ai/config.json",
          providers: {
            anthropic: {
              settings: { baseURL: `${address}/v1`, apiKey: NO_KEY },
              models: {
                bench: {
                  modelID: model,
                  name: "The model that is compared",
                  limit: { context: 200_000, output: 32_000 },
                },
              },
            },
          },
        }),
      },
    }),
    answer: (stdout, exitCode) => {
      const told = events(stdout) as { type?: string; part?: TextPart }[];
      const texts = told.flatMap(({ type, part }) =>
        type === "text" && part ? [part] : [],
      );
      const last = texts.at(-1)?.messageID;
      return {
        reply: texts
          .filter(({ messageID }) => messageID === last)
          .map(({ text }) => text)
          .join("\n"),
        gaveUp: exitCode !== 0 || told.some(({ type }) => type === "error"),
      };
    },
  },
];
