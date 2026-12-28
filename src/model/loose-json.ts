/** Says in plain words why a text is not JSON. The model reads it. */
class JsonProblem extends Error {}

const CLOSER = { "{": "}", "[": "]" } as const;
type Closer = (typeof CLOSER)[keyof typeof CLOSER];

/** Words that Python writes in another way. */
const LITERALS: Record<string, string> = {
  True: "true",
  False: "false",
  None: "null",
};

const VALID_ESCAPE = /\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})/y;
const PLAIN_TEXT = /[^"'\\\u0000-\u001f]+/y;
const WORD = /[^\s,:{}[\]"']+/y;
const SPACE = /\s+/y;

/** What the pattern matches exactly at this place. */
function matchAt(pattern: RegExp, text: string, index: number): string {
  pattern.lastIndex = index;
  return pattern.exec(text)?.[0] ?? "";
}

/**
 * Copies one quoted text as valid JSON. Its end is never guessed: a text without
 * a closing quote was cut off, and half a file must not be written.
 */
function copyText(
  source: string,
  start: number,
): { json: string; end: number } {
  const quote = source[start];
  const parts = ['"'];
  let index = start + 1;
  while (index < source.length) {
    const char = source[index];
    if (char === quote) {
      const end = index + 1;
      const next = source[end + matchAt(SPACE, source, end).length];
      if (next !== undefined && !",:}]".includes(next))
        throw new JsonProblem(
          `a text contains a ${quote} that is not written as \\${quote}`,
        );
      parts.push('"');
      return { json: parts.join(""), end };
    }
    const plain = matchAt(PLAIN_TEXT, source, index);
    if (plain) {
      parts.push(plain);
      index += plain.length;
    } else if (char === "\\") {
      const escape = matchAt(VALID_ESCAPE, source, index);
      // \' is a quote. Anything else is a backslash that was meant literally, as
      // in the regular expression \d.
      parts.push(escape || (source[index + 1] === "'" ? "'" : "\\\\"));
      index += escape.length || (source[index + 1] === "'" ? 2 : 1);
    } else {
      // A quote of the other kind, or a line break that was not escaped.
      parts.push(char === "'" ? char : JSON.stringify(char).slice(1, -1));
      index++;
    }
  }
  throw new JsonProblem("it stops in the middle of a text");
}

/** Rewrites almost-JSON as JSON, in one pass. Throws where it would have to guess. */
function normalize(source: string): string {
  const parts: string[] = [];
  const open: Closer[] = [];
  /** The last part that is not space, and what it is. */
  let last = { index: -1, kind: "" };
  const add = (text: string, kind: string): void => {
    last = { index: parts.push(text) - 1, kind };
  };

  let index = 0;
  while (index < source.length) {
    const char = source[index];
    const space = matchAt(SPACE, source, index);
    if (space) {
      index += space.length;
    } else if (char === '"' || char === "'") {
      const { json, end } = copyText(source, index);
      add(json, "text");
      index = end;
    } else if (char === "{" || char === "[") {
      open.push(CLOSER[char]);
      add(char, "open");
      index++;
    } else if (char === "}" || char === "]") {
      if (last.kind === ",") parts[last.index] = "";
      if (open.at(-1) !== char && !open.includes(char))
        throw new JsonProblem(`a ${char} has no opening bracket`);
      while (open.at(-1) !== char) parts.push(open.pop()!);
      add(open.pop()!, "close");
      index++;
      if (open.length > 0) continue;
      // One bracket too many at the end does no harm.
      if (/[^\s}\]`;]/.test(source.slice(index)))
        throw new JsonProblem("there is more text after the JSON");
      return parts.join("");
    } else if (char === "," || char === ":") {
      add(char, char);
      index++;
    } else {
      const word = matchAt(WORD, source, index);
      index += word.length;
      const isKey =
        open.at(-1) === "}" && (last.kind === "open" || last.kind === ",");
      if (isKey) add(JSON.stringify(word), "text");
      else add(LITERALS[word] ?? word, /\d$/.test(word) ? "number" : "word");
    }
  }
  // After a comma or colon something is missing, and a number may go on.
  if (open.length > 0 && [",", ":", "number"].includes(last.kind))
    throw new JsonProblem("it stops before the end");
  return parts.join("") + open.reverse().join("");
}

function withoutCodeFence(text: string): string {
  if (!text.startsWith("```")) return text;
  const body = text.slice(text.indexOf("\n") + 1);
  return body.endsWith("```") ? body.slice(0, -3) : body;
}

export type LooseJson =
  { value: unknown; exact: boolean } | { problem: string };

/**
 * Reads JSON the way models write it: in a code block, with trailing commas,
 * missing closing brackets, single quotes, or line breaks inside texts. Refuses
 * where the meaning is not certain. Takes time in proportion to the length.
 */
export function parseLooseJson(source: string): LooseJson {
  try {
    return { value: JSON.parse(source), exact: true };
  } catch {
    if (!source.trim()) return { problem: "it is empty" };
  }
  try {
    return {
      value: JSON.parse(normalize(withoutCodeFence(source.trim()))),
      exact: false,
    };
  } catch (error) {
    return {
      problem:
        error instanceof JsonProblem
          ? error.message
          : "a comma, colon or value is missing or in the wrong place",
    };
  }
}
