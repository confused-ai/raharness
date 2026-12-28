import type { JSONSchema7 } from "ai";
import { z } from "zod";
import { inputHelp } from "./input-help";
import type { Attachment } from "../types";
import type { KnownFiles } from "./known-files";

/** What the model is told about a tool. */
export type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: JSONSchema7;
};

/** What a call touches. Decides which calls may run side by side. */
export type ToolEffect =
  | { kind: "none" }
  | { kind: "read-file" | "write-file"; path: string }
  | { kind: "read-workspace" }
  /** Another agent, which may read everything, but only change these. */
  | { kind: "write-within"; paths: string[] }
  | { kind: "run-command" };

/** A task for another agent. */
export type AgentRequest = {
  agent: string;
  task: string;
  /** Otherwise it only gets read-only tools, and those that change files if `changes` is set. */
  fullAccess: boolean;
  /** The files and folders that it may change. */
  changes?: string[];
  /** Have it done again, although the result of the same task is known. */
  isFresh?: boolean;
};

/** `note` is what the harness has to say about the answer. */
export type AgentAnswer = { text: string; note?: string };

export type RunAgent = (request: AgentRequest) => Promise<AgentAnswer>;

export type ToolContext = {
  timeoutMs: number;
  /** The longest result that fits the model. Default: MAX_TOOL_OUTPUT_CHARS. */
  maxOutputChars?: number;
  signal?: AbortSignal;
  /** Not set where agents cannot start others. */
  runAgent?: RunAgent;
  /** What the model has read. Without it, any file may be changed. */
  files?: KnownFiles;
  /** Shows the user the latest lines of a call that takes long. No secrets. */
  onOutput?: (latest: string[]) => void;
  /** Shows the agent an image along with the result. */
  attach?: (image: Attachment) => void;
  /** Tells the agent something about the result, in the name of the harness. */
  addNote?: (note: string) => void;
  /** The input as it was sent: the same object for the question and the run. Set by `defineTool`. */
  call?: object;
};

/** When an earlier result can take the place of a call. */
export type Reuse = {
  /** What the call is for: the same for all calls that want the same. */
  intent: string;
  /** "everywhere": also in other folders. */
  scope: "workspace" | "everywhere";
  /** What can make a result wrong, besides its age: a change to a file, or nothing that shows. */
  dependsOn: "workspace" | "time";
  maxAgeMs: number;
  /** What else must be the same. */
  conditions?: string;
  /** Whether a result is worth keeping, and still complete. */
  isUsable?: (output: string) => boolean | Promise<boolean>;
  /** The agent wants it done again. */
  isFresh?: boolean;
};

/** What is known about a call before it may run. */
export type ApprovalContext = Pick<ToolContext, "files">;

/** All functions take the input as the model sent it, and throw if it is invalid. */
export type Tool = {
  definition: ToolDefinition;
  /** Never changes anything, whatever the input. */
  readOnly: boolean;
  /** The same call can give another result although no tool changed anything. */
  volatile?: boolean;
  effect: (rawInput: unknown) => ToolEffect;
  /**
   * Why a call needs the user's approval, or undefined if it does not. Throws if
   * it is already clear that the call cannot work.
   */
  approvalReason: (
    rawInput: unknown,
    context?: ApprovalContext,
  ) => Promise<string | undefined>;
  /** Undefined if the call must always run. */
  reuse?: (rawInput: unknown) => Reuse | undefined;
  /**
   * Tools that act on the same thing outside the workspace. A call that is not
   * read-only makes earlier results of all of them worthless.
   */
  group?: string;
  /** From an MCP server or a plugin. If there are many, only some are sent. */
  isExternal?: boolean;
  /** The same tool as this agent gets it, if that is not the same for all. */
  forAgent?: (agent: { skills?: string[] }) => Tool;
  run: (rawInput: unknown, context: ToolContext) => Promise<string>;
};

type ToolSpec<Schema extends z.ZodObject> = {
  name: string;
  description: string;
  input: Schema;
  /** Default: false. */
  readOnly?: boolean;
  /** Default: false. */
  volatile?: boolean;
  effect?: (input: z.output<Schema>) => ToolEffect;
  approvalReason?: (
    input: z.output<Schema>,
    context: ApprovalContext & { call: object },
  ) => string | undefined | Promise<string | undefined>;
  /** Default: every call runs. Gives the tool one more option, `fresh`. */
  reuse?: (input: z.output<Schema>) => Reuse | undefined;
  group?: string;
  run: (input: z.output<Schema>, context: ToolContext) => Promise<string>;
};

// Messages complete the sentence "Tool input 'name' ...".
export const text = (description: string) =>
  z.string("must be a string.").describe(description);

export const nonEmptyText = (description: string) =>
  z
    .string("must be a non-empty string.")
    .min(1, "must be a non-empty string.")
    .describe(description);

export const positiveInteger = (description: string) =>
  z
    .int("must be a whole number of 1 or more.")
    .min(1, "must be a whole number of 1 or more.")
    .describe(description);

export const flag = (description: string) =>
  z.boolean("must be true or false.").describe(description);

export const FRESH =
  "Set to true to have it done again, although a recent result is known and nothing has changed since. Rarely needed.";

export function asInputObject(rawInput: unknown): Record<string, unknown> {
  if (
    typeof rawInput !== "object" ||
    rawInput === null ||
    Array.isArray(rawInput)
  )
    throw new Error("Tool input must be an object.");
  return rawInput as Record<string, unknown>;
}

function parseInput<Schema extends z.ZodObject>(
  schema: Schema,
  definition: ToolDefinition,
  rawInput: unknown,
): z.output<Schema> {
  const input = asInputObject(rawInput);
  const parse = (isUsed: (key: string) => boolean) =>
    schema.safeParse(
      Object.fromEntries(Object.entries(input).filter(([key]) => isUsed(key))),
    );
  // Some models send null for the options that they do not use, or "".
  const isGiven = (key: string): boolean => input[key] !== null;
  let result = parse(isGiven);
  if (!result.success) {
    const wrong = new Set(result.error.issues.map(({ path }) => path[0]));
    result = parse(
      (key) => isGiven(key) && !(input[key] === "" && wrong.has(key)),
    );
  }
  if (result.success) return result.data;
  const [{ path, message }] = result.error.issues;
  throw new Error(
    `Tool input '${path.join(".")}' ${message}\n${inputHelp(definition, String(path[0]))}`,
  );
}

function toInputSchema(schema: z.ZodObject): JSONSchema7 {
  const { $schema, ...jsonSchema } = z.toJSONSchema(schema, {
    override: ({ jsonSchema: node }) => {
      // Not every provider accepts these. Input is checked before it is used.
      delete node.minLength;
      delete node.minimum;
      delete node.maximum;
    },
  });
  return jsonSchema as JSONSchema7;
}

export function defineTool<Schema extends z.ZodObject>({
  name,
  description,
  input: schema,
  readOnly = false,
  volatile = false,
  effect,
  approvalReason,
  reuse,
  group,
  run,
}: ToolSpec<Schema>): Tool {
  // A tool can have an option of that name with another meaning.
  const hasFresh = reuse !== undefined && !("fresh" in schema.shape);
  const accepted = hasFresh
    ? schema.extend({ fresh: flag(FRESH).optional() })
    : schema;
  const definition = {
    name,
    description,
    inputSchema: toInputSchema(accepted),
  };
  const parse = (rawInput: unknown) => {
    if (!hasFresh) return parseInput(schema, definition, rawInput);
    const { fresh, ...input } = asInputObject(rawInput);
    return parseInput(schema, definition, input);
  };
  const isFresh = (rawInput: unknown): boolean =>
    hasFresh && asInputObject(rawInput).fresh === true;
  return {
    definition,
    readOnly,
    volatile,
    effect: (rawInput) => effect?.(parse(rawInput)) ?? { kind: "none" },
    approvalReason: async (rawInput, context) =>
      approvalReason?.(parse(rawInput), {
        ...context,
        call: rawInput as object,
      }),
    reuse: (rawInput) => {
      const found = reuse?.(parse(rawInput));
      return found && { ...found, isFresh: isFresh(rawInput) };
    },
    group,
    run: async (rawInput, context) =>
      run(parse(rawInput), { ...context, call: rawInput as object }),
  };
}
