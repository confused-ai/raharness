/** What the browser is told about a key. */
export type Key = {
  /** As the user is told, such as "Control+K". */
  name: string;
  key: string;
  code: string;
  keyCode: number;
  modifiers: number;
  /** What it writes into a field, if that is what it does. */
  text?: string;
  /** Writes a character, also one that only a field would get. */
  isCharacter: boolean;
};

/** Their bits in the protocol of the browser. */
const MODIFIERS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
type Modifier = keyof typeof MODIFIERS;

const NAMED: Record<string, number> = {
  Enter: 13,
  Tab: 9,
  Escape: 27,
  Space: 32,
  Backspace: 8,
  Delete: 46,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Home: 36,
  End: 35,
  PageUp: 33,
  PageDown: 34,
};

const ALIASES: Record<string, string> = {
  ctrl: "Control",
  cmd: "Meta",
  command: "Meta",
  option: "Alt",
  esc: "Escape",
  return: "Enter",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
};

const SIGNS: Record<string, [code: string, keyCode: number]> = {
  "/": ["Slash", 191],
  "?": ["Slash", 191],
  ".": ["Period", 190],
  ",": ["Comma", 188],
  ";": ["Semicolon", 186],
  "'": ["Quote", 222],
  "[": ["BracketLeft", 219],
  "]": ["BracketRight", 221],
  "\\": ["Backslash", 220],
  "`": ["Backquote", 192],
  "-": ["Minus", 189],
  "=": ["Equal", 187],
};

const KNOWN = [...Object.keys(MODIFIERS), ...Object.keys(NAMED)];

function fullName(part: string): string {
  const lower = part.toLowerCase();
  return (
    ALIASES[lower] ?? KNOWN.find((name) => name.toLowerCase() === lower) ?? part
  );
}

/** Reads a key such as "Escape", "/" or "Control+K". */
export function parseKey(written: string): Key {
  const parts = written.split("+").map((part) => fullName(part.trim()));
  const last = parts.pop() ?? "";
  const unknown = parts.find((part) => !(part in MODIFIERS));
  const isLetter = /^[a-z]$/i.test(last);
  const isDigit = /^\d$/.test(last);
  const isNamed = Object.hasOwn(NAMED, last);
  const isSign = Object.hasOwn(SIGNS, last);
  if (unknown !== undefined || !(isLetter || isDigit || isNamed || isSign))
    throw new Error(
      `There is no key ${JSON.stringify(written)}. Use one of ${Object.keys(NAMED).join(", ")}, or one letter, digit or sign, if needed after Control+, Alt+, Shift+ or Meta+.`,
    );
  const held = new Set(parts as Modifier[]);
  if (isLetter && last !== last.toLowerCase() && held.size === 0)
    held.add("Shift");
  const isCommand = held.has("Control") || held.has("Meta") || held.has("Alt");
  // The clipboard is the user's, and can hold anything.
  if ((held.has("Control") || held.has("Meta")) && /^[cvx]$/i.test(last))
    throw new Error('The clipboard belongs to the user. Use action "type".');
  const letter = held.has("Shift") ? last.toUpperCase() : last.toLowerCase();
  const key = last === "Space" ? " " : isLetter ? letter : last;
  const [code, keyCode] = isNamed
    ? [last, NAMED[last]!]
    : isLetter
      ? [`Key${last.toUpperCase()}`, last.toUpperCase().charCodeAt(0)]
      : isDigit
        ? [`Digit${last}`, last.charCodeAt(0)]
        : SIGNS[last]!;
  const isCharacter = !isCommand && key.length === 1;
  return {
    name: [...held, isLetter ? last.toUpperCase() : last].join("+"),
    key,
    code,
    keyCode,
    modifiers: [...held].reduce((bits, name) => bits | MODIFIERS[name], 0),
    text: isCharacter ? key : last === "Enter" && !isCommand ? "\r" : undefined,
    isCharacter,
  };
}
