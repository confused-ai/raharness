import { parseLooseJson } from "./loose-json";

/** A tool call that the model wrote into its text instead of making it. */
export type WrittenCall = {
  name: string;
  /** Not checked yet: an object, or JSON as text. */
  input: unknown;
  /** Why it cannot run, for example because its end is missing. */
  problem?: string;
};

export type WrittenCalls = {
  /** What the model said before the calls. */
  text: string;
  calls: WrittenCall[];
};

/** How models start a call. No other text looks like this by accident. */
const MARKER =
  /<tool_call>|<function=|\[TOOL_CALLS\]|<\|python_tag\|>|<\|tool_call\|>/;

const INPUT_KEYS = ["arguments", "parameters", "input", "args"];
const CALL_KEYS = new Set([...INPUT_KEYS, "name", "id", "type"]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads `{"name": …, "arguments": …}`, a list of them, or OpenAI's form. */
function callsIn(value: unknown): WrittenCall[] | undefined {
  if (Array.isArray(value)) {
    const calls = value.map(callsIn);
    return calls.length > 0 && calls.every((call) => call !== undefined)
      ? calls.flat()
      : undefined;
  }
  if (!isObject(value)) return undefined;
  if (isObject(value.function)) return callsIn(value.function);
  const key = INPUT_KEYS.find((each) => each in value);
  const isCall =
    typeof value.name === "string" &&
    key !== undefined &&
    Object.keys(value).every((each) => CALL_KEYS.has(each));
  return isCall
    ? [{ name: value.name as string, input: value[key] }]
    : undefined;
}

/** Splits at every place where `marker` stands. Leaves out what is before the first. */
const partsAfter = (text: string, marker: string): string[] =>
  text.split(marker).slice(1);

/** `before` the end marker, or everything if the model left the marker out. */
function until(text: string, end: string): { body: string; closed: boolean } {
  const index = text.indexOf(end);
  return index < 0
    ? { body: text, closed: false }
    : { body: text.slice(0, index), closed: true };
}

/** `<parameter=path>src/a.ts</parameter>`: all values are texts. */
function parametersIn(
  body: string,
  functionClosed: boolean,
): Pick<WrittenCall, "input" | "problem"> {
  const input: Record<string, unknown> = {};
  let problem: string | undefined;
  const parts = partsAfter(body, "<parameter=");
  for (const [index, part] of parts.entries()) {
    const nameEnd = part.indexOf(">");
    const name = part.slice(0, Math.max(nameEnd, 0)).trim();
    const { body: value, closed } = until(
      part.slice(nameEnd + 1),
      "</parameter>",
    );
    // The value of the last one may be cut off, unless something follows it.
    if (!closed && index === parts.length - 1 && !functionClosed)
      problem = `it stops in the middle of '${name}'`;
    input[name] = value.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
  }
  return problem ? { input, problem } : { input };
}

/** `<function=name>` with JSON or with `<parameter=…>` inside. */
const functionCalls = (text: string): WrittenCall[] =>
  partsAfter(text, "<function=").map((part) => {
    const nameEnd = part.indexOf(">");
    const name = part.slice(0, Math.max(nameEnd, 0)).trim();
    const { body, closed } = until(part.slice(nameEnd + 1), "</function>");
    if (body.includes("<parameter="))
      return { name, ...parametersIn(body, closed) };
    const { body: json } = until(body, "</tool_call>");
    return { name, input: json.trim() || {} };
  });

/** One call as JSON. If it is broken, at least its name says what was wanted. */
function jsonCalls(source: string): WrittenCall[] {
  const json = source.trim();
  // Mistral: name[ARGS]{…} or name{…}
  const named = /^([\w.-]+)\s*(?:\[ARGS\])?\s*(?=\{)/.exec(json);
  if (named) return [{ name: named[1], input: json.slice(named[0].length) }];
  const parsed = parseLooseJson(json);
  if ("value" in parsed) return callsIn(parsed.value) ?? [];
  const [, wanted] = /"name"\s*:\s*"([^"\n]+)"/.exec(json) ?? [];
  return wanted ? [{ name: wanted, input: {}, problem: parsed.problem }] : [];
}

function markedCalls(text: string): WrittenCall[] {
  if (text.includes("<function=")) return functionCalls(text);
  if (text.startsWith("<tool_call>"))
    return partsAfter(text, "<tool_call>").flatMap((part) =>
      jsonCalls(until(part, "</tool_call>").body),
    );
  return jsonCalls(text.replace(MARKER, ""));
}

/** JSON at the very end of a reply, alone or in a code block. */
function bareCalls(text: string): WrittenCalls | undefined {
  const start = text.search(
    // Not from every blank line again: some models end in thousands of them.
    /^(?:```\w*[^\S\n]*\n|(?<!\n[^\S\n]*\n))\s*[[{]\s*(?:[[{]\s*)?"(?:name|type|function|id)"/m,
  );
  if (start < 0) return undefined;
  const parsed = parseLooseJson(text.slice(start));
  const calls = "value" in parsed ? callsIn(parsed.value) : undefined;
  return calls && { text: text.slice(0, start), calls };
}

/**
 * Finds tool calls in the text of a model that has no other way to make them, or
 * whose server did not recognize them. JSON without a marker only counts if it
 * names a tool that exists.
 */
export function findWrittenCalls(
  text: string,
  isTool: (name: string) => boolean,
): WrittenCalls | undefined {
  const start = text.search(MARKER);
  if (start < 0) {
    const bare = bareCalls(text);
    return bare?.calls.every(({ name }) => isTool(name)) ? bare : undefined;
  }
  // What follows the calls was written without knowing their results.
  const calls = markedCalls(text.slice(start));
  return calls.length > 0 ? { text: text.slice(0, start), calls } : undefined;
}

/** The longest marker, so that one is noticed that arrives in two parts. */
const MAX_MARKER_CHARS = 14;
/** A reply that starts with JSON, or could: more of it has to arrive first. */
const JSON_START = /^\s*(?:```\w*\s*(?:[[{]|$)|[[{]|$)/;

/**
 * Passes a streamed reply on, but holds back what may be a call, which the user
 * should not see as text.
 */
export class WrittenCallFilter {
  private held = "";
  private isStart = true;
  private isCall = false;

  constructor(private readonly show: (text: string) => void) {}

  add(text: string): void {
    this.held += text;
    if (this.isCall || (this.isStart && JSON_START.test(this.held))) return;
    this.isStart = false;
    let end = this.held.search(MARKER);
    this.isCall = end >= 0;
    if (!this.isCall) {
      const partFrom = Math.max(this.held.length - MAX_MARKER_CHARS, 0);
      const part = this.held.slice(partFrom).search(/[<[][^>\]]*$/);
      end = part < 0 ? this.held.length : partFrom + part;
    }
    if (end > 0) this.show(this.held.slice(0, end));
    this.held = this.held.slice(end);
  }

  /** Shows what was held back, unless it was a call. */
  end(wasCall: boolean): void {
    if (!wasCall && this.held) this.show(this.held);
    this.held = "";
  }
}
