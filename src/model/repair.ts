import type { JSONSchema7, JSONSchema7Definition } from "json-schema";
import type { ToolDefinition } from "../tools/tool";
import {
  responseText,
  type AssistantBlock,
  type ModelResponse,
  type ToolUseBlock,
} from "../types";
import { parseLooseJson } from "./loose-json";
import { findWrittenCalls } from "./text-calls";

/** `text`: the call was written into the reply. The others say what was wrong. */
export type RepairKind = "syntax" | "name" | "fields" | "types" | "text";
export type Repair = { tool: string; kinds: RepairKind[] };

/** Names from other harnesses, which models have seen in training. */
const TOOL_ALIASES: Record<string, string[]> = {
  read_file: ["read", "cat", "view", "open_file", "view_file", "get_file"],
  write_file: ["write", "create_file", "save_file", "create"],
  edit_file: ["edit", "str_replace", "replace", "replace_in_file", "patch"],
  create_document: ["write_document", "make_document"],
  create_media: [
    "generate_image",
    "create_image",
    "image_generation",
    "generate_video",
    "text_to_speech",
  ],
  search_files: ["grep", "search", "find", "rg", "search_code", "grep_search"],
  code_map: ["repo_map", "map_code", "list_definitions"],
  run_command: [
    "bash",
    "shell",
    "sh",
    "exec",
    "execute",
    "execute_command",
    "run_shell_command",
    "run",
    "terminal",
  ],
  fetch_url: ["fetch", "web_fetch", "open_url", "browse"],
  use_browser: ["browser", "open_browser", "browser_use"],
  web_search: ["search_web", "websearch", "internet_search", "google"],
  calculate: ["calc", "calculator", "math"],
  update_tasks: ["todo_write", "write_todos", "update_plan", "todo"],
};

/** The same for the fields of a tool, in order of preference. */
const FIELD_ALIASES: Record<string, string[]> = {
  path: ["file_path", "filepath", "filename", "file", "directory", "dir"],
  command: ["cmd", "script"],
  pattern: ["query", "regex", "search"],
  old_text: ["old_string", "old_str", "old"],
  new_text: ["new_string", "new_str", "new"],
  content: ["contents", "text", "file_text"],
  expression: ["expr"],
  url: ["uri", "link"],
};

const WRAPPERS = ["arguments", "input", "parameters", "params", "args"];

/** What stays when only the spelling differs: ReadFile, read-file, read_file. */
const letters = (name: string): string =>
  name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

const only = <T>(items: T[]): T | undefined =>
  items.length === 1 ? items[0] : undefined;

const isObject = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Finds the one tool that a wrong name can mean, or nothing. */
export function resolveToolName(
  written: string,
  names: readonly string[],
): string | undefined {
  if (names.includes(written)) return written;
  // Some models add their own tokens or a namespace: functions.read_file.
  const plain = written.replace(/<\|.*$/s, "");
  const wanted = new Set(
    [plain, plain.split(/[./:]/).at(-1) ?? ""].map(letters).filter(Boolean),
  );
  return (
    only(names.filter((name) => wanted.has(letters(name)))) ??
    only(
      names.filter((name) =>
        TOOL_ALIASES[name]?.some((alias) => wanted.has(letters(alias))),
      ),
    )
  );
}

type Schema = JSONSchema7Definition | undefined;
type Properties = Record<string, JSONSchema7Definition>;
type Fields = Record<string, unknown>;

function typesOf(schema: JSONSchema7): string[] {
  return schema.type === undefined ? [] : [schema.type].flat();
}

function hasType(value: unknown, type: string): boolean {
  switch (type) {
    case "integer":
      return Number.isInteger(value);
    case "null":
      return value === null;
    case "array":
      return Array.isArray(value);
    case "object":
      return isObject(value);
    default:
      return typeof value === type;
  }
}

/** Only checks the outermost type: tools check the rest themselves. */
function fits(value: unknown, schema: JSONSchema7): boolean {
  const types = typesOf(schema);
  if (schema.enum) return schema.enum.includes(value as never);
  return types.length === 0 || types.some((type) => hasType(value, type));
}

const BOOLEANS: Record<string, boolean> = { true: true, false: false };

/** The value that a text stands for, if it is written exactly like that. */
function fromText(text: string, type: string): unknown {
  const trimmed = text.trim();
  if (type === "integer" || type === "number")
    return String(Number(trimmed)) === trimmed ? Number(trimmed) : text;
  if (type === "boolean")
    return ownValue(BOOLEANS, trimmed.toLowerCase()) ?? text;
  if (type !== "array" && type !== "object") return text;
  if (!trimmed.startsWith(type === "array" ? "[" : "{")) return text;
  const parsed = parseLooseJson(trimmed);
  return "value" in parsed ? parsed.value : text;
}

/** One value where a list of such values is wanted. */
function asList(value: unknown, { items }: JSONSchema7): unknown {
  if (typeof items !== "object" || Array.isArray(items)) return value;
  // This was meant to be a list, but is broken.
  if (typeof value === "string" && value.trim().startsWith("[")) return value;
  const item = coerce(value, items);
  return fits(item, items) ? [item] : value;
}

/**
 * Turns a value into the type that the schema wants, where nothing gets lost:
 * "5" is 5, but 5 does not become a text. Returns the same value otherwise.
 */
function coerce(value: unknown, schema: Schema): unknown {
  if (typeof schema !== "object" || value === null) return value;
  const options = [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])].filter(
    (option) => typeof option === "object",
  );
  if (options.length > 0) {
    const fitting =
      options.find((option) => fits(value, option)) ??
      options.find((option) => fits(coerce(value, option), option));
    return coerce(value, fitting);
  }
  if (schema.enum) {
    if (fits(value, schema) || typeof value !== "string") return value;
    return (
      only(
        schema.enum.filter((each) => letters(String(each)) === letters(value)),
      ) ?? value
    );
  }
  let result: unknown = value;
  if (!fits(result, schema)) {
    const [type] = typesOf(schema).filter((each) => each !== "null");
    if (typeof result === "string") result = fromText(result, type);
    if (type === "array" && !Array.isArray(result))
      result = asList(result, schema);
    if (!fits(result, schema)) return value;
  }
  if (Array.isArray(result) && !Array.isArray(schema.items))
    return coerceItems(result, schema.items);
  if (isObject(result) && schema.properties)
    return coerceFields(result, schema.properties);
  return result;
}

/** Returns the same list if nothing changed, which shows that nothing was wrong. */
function coerceItems(items: unknown[], schema: Schema): unknown[] {
  const coerced = items.map((item) => coerce(item, schema));
  return coerced.some((item, index) => item !== items[index]) ? coerced : items;
}

/** Returns the same object if nothing changed. */
function coerceFields(input: Fields, properties: Properties): Fields {
  let changed = false;
  const entries = Object.entries(input).map(([key, value]) => {
    const coerced = coerce(value, ownValue(properties, key));
    changed ||= coerced !== value;
    return [key, coerced];
  });
  return changed ? Object.fromEntries(entries) : input;
}

const ownValue = <T>(from: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(from, key) ? from[key] : undefined;

/** Gives fields the names that the schema has. Never replaces a field. */
function renameFields(input: Fields, properties: Properties): Fields {
  const known = Object.keys(properties);
  const taken = new Set(
    Object.keys(input).filter((key) => known.includes(key)),
  );
  let renamed = false;
  const entries = Object.entries(input).map(([key, value]) => {
    if (known.includes(key)) return [key, value];
    const target =
      only(known.filter((name) => letters(name) === letters(key))) ??
      known.find((name) => FIELD_ALIASES[name]?.includes(key.toLowerCase()));
    if (!target || taken.has(target)) return [key, value];
    taken.add(target);
    renamed = true;
    return [target, value];
  });
  return renamed ? Object.fromEntries(entries) : input;
}

/** Some models put the input into one more object: {"arguments": {…}}. */
function unwrap(input: Fields, properties: Properties): Fields {
  const [key, ...others] = Object.keys(input);
  if (!key || others.length > 0) return input;
  if (!WRAPPERS.includes(key) || Object.hasOwn(properties, key)) return input;
  const inner = fromText(
    typeof input[key] === "string" ? input[key] : "",
    "object",
  );
  if (isObject(inner)) return inner;
  return isObject(input[key]) ? input[key] : input;
}

/** Providers refuse the whole conversation over a name with other characters. */
const safeName = (name: string): string =>
  name.replace(/[^\w-]/g, "_").slice(0, 64) || "unknown";

/** Mistral takes no other form of id than nine letters or digits. */
const newId = (): string => crypto.randomUUID().replaceAll("-", "").slice(0, 9);

function repairCall(
  call: ToolUseBlock,
  tools: Map<string, ToolDefinition>,
): { call: ToolUseBlock; kinds: RepairKind[] } {
  const kinds: RepairKind[] = [];
  const name = resolveToolName(call.name, [...tools.keys()]);
  if (name !== undefined && name !== call.name) kinds.push("name");
  const fixed: ToolUseBlock = {
    ...call,
    id: call.id || newId(),
    name: name ?? safeName(call.name),
  };

  let input = call.input;
  if (!isObject(input)) {
    const text = typeof input === "string" ? input : JSON.stringify(input);
    let parsed = parseLooseJson(text ?? "");
    // The whole object as one text, inside quotes.
    if ("value" in parsed && typeof parsed.value === "string")
      parsed = parseLooseJson(parsed.value);
    if ("value" in parsed && isObject(parsed.value)) {
      input = parsed.value;
      kinds.push("syntax");
    } else {
      const reason =
        "problem" in parsed ? parsed.problem : "it must be one object";
      return {
        call: { ...fixed, input: {}, problem: call.problem ?? reason },
        kinds: [],
      };
    }
  }

  const properties = name && tools.get(name)?.inputSchema.properties;
  if (!properties || call.problem) return { call: { ...fixed, input }, kinds };
  const given = input as Fields;
  const renamed = renameFields(unwrap(given, properties), properties);
  if (renamed !== given) kinds.push("fields");
  const typed = coerceFields(renamed, properties);
  if (typed !== renamed) kinds.push("types");
  return { call: { ...fixed, input: typed }, kinds };
}

/** Moves calls out of the text, so that the reply looks as if they had been made. */
function takeWrittenCalls(
  response: ModelResponse,
  names: string[],
): ModelResponse | undefined {
  const found = findWrittenCalls(
    responseText(response),
    (name) => resolveToolName(name, names) !== undefined,
  );
  if (!found) return undefined;
  const text = found.text.trimEnd();
  const content: AssistantBlock[] = [
    ...response.content.filter(({ type }) => type !== "text"),
    ...(text ? [{ type: "text" as const, text }] : []),
    ...found.calls.map((call) => ({
      type: "tool_use" as const,
      id: newId(),
      ...call,
    })),
  ];
  const { stop_reason: reason } = response;
  return {
    ...response,
    content,
    stop_reason: reason === "end_turn" ? "tool_use" : reason,
  };
}

/**
 * Makes the calls of a reply usable where their meaning is certain. A call that
 * stays broken gets a `problem`, which the model is told instead of a result.
 * Permissions are checked later, so they see the call as it will run. `written`
 * says whether the calls were part of the text.
 */
export function repairReply(
  response: ModelResponse,
  definitions: ToolDefinition[],
  readsText: boolean,
): { response: ModelResponse; repairs: Repair[]; written: boolean } {
  const tools = new Map(definitions.map((each) => [each.name, each]));
  const isCall = (block: AssistantBlock) => block.type === "tool_use";
  const written =
    readsText && tools.size > 0 && !response.content.some(isCall)
      ? takeWrittenCalls(response, [...tools.keys()])
      : undefined;
  const reply = written ?? response;
  if (!reply.content.some(isCall))
    return { response, repairs: [], written: false };

  const repairs: Repair[] = [];
  const content = reply.content.map((block) => {
    if (block.type !== "tool_use") return block;
    // Calls of a reply that was cut off never run: nothing in them is certain.
    if (reply.stop_reason !== "tool_use")
      return { ...block, input: isObject(block.input) ? block.input : {} };
    const { call, kinds } = repairCall(block, tools);
    if (written) kinds.push("text");
    if (kinds.length > 0) repairs.push({ tool: call.name, kinds });
    return call;
  });
  return {
    response: { ...reply, content },
    repairs,
    written: written !== undefined,
  };
}
