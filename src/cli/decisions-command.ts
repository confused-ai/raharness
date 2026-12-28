import { printable } from "../printable";
import { hideSecrets } from "../secrets";
import type { DecisionStore, SavedDecision } from "../storage/decision-store";
import type { ToolUseBlock } from "../types";
import { NOBODY } from "./permissions";

const MAX_LISTED = 30;
const MAX_LISTED_ALL = 200;
const MAX_CALL_CHARS = 200;
const MAX_BY_CHARS = 120;

/** What says most about a call, first, as the line is cut. */
const TELLING = [
  "sites",
  "localhost",
  "command",
  "path",
  "url",
  "query",
  "task",
  "action",
];
/** Longer values, such as the content of a file, are only in the conversation. */
const MAX_VALUE_CHARS = 100;

/** One line that says what a call would do, for the record of decisions. */
export function summarizeCall({ input }: ToolUseBlock): string {
  if (!input || typeof input !== "object") return "";
  const fields = Object.entries(input).toSorted(
    ([one], [other]) => rank(one) - rank(other),
  );
  const text = fields
    .map(([key, value]) => {
      const shown = typeof value === "string" ? value : JSON.stringify(value);
      if (key === "command") return shown;
      const isLong = shown.length > MAX_VALUE_CHARS && !TELLING.includes(key);
      return `${key}: ${isLong ? "…" : shown}`;
    })
    .join(", ");
  // Before it is cut: half of a secret no longer looks like one.
  return printable(hideSecrets(text), MAX_CALL_CHARS);
}

function rank(key: string): number {
  const at = TELLING.indexOf(key);
  return at < 0 ? TELLING.length : at;
}

const DECIDERS: Record<string, string> = {
  user: "you",
  judge: "the check of auto mode",
  [NOBODY]: "nobody was there to ask",
};

function describe(decision: SavedDecision, withFolder: boolean): string {
  const { time, allowed, tool, summary, agent, by, folder } = decision;
  const what = [printable(tool), printable(summary, MAX_CALL_CHARS)]
    .filter(Boolean)
    .join("  ");
  const who = DECIDERS[by] ?? printable(by, MAX_BY_CHARS);
  const where = withFolder ? `, in ${printable(folder, MAX_CALL_CHARS)}` : "";
  return [
    `${new Date(time).toLocaleString()}  ${allowed ? "allowed" : "REFUSED"}  ${what}`,
    `   by: ${who}. Agent: ${printable(agent)}${where}`,
  ].join("\n");
}

/** Runs /decisions. Returns undefined for other input. */
export function decisionsCommand(
  input: string,
  store: DecisionStore | undefined,
  folder: string,
): string | undefined {
  const [name, ...words] = input.toLowerCase().split(/\s+/);
  if (name !== "/decisions") return undefined;
  const unknown = words.find((word) => word !== "refused" && word !== "all");
  if (unknown) return "Use /decisions, /decisions refused or /decisions all.";
  if (!store) return "Decisions are not saved in this session.";
  const refused = words.includes("refused");
  const everywhere = words.includes("all");
  const limit = everywhere ? MAX_LISTED_ALL : MAX_LISTED;
  // One more than is shown tells whether there are more.
  const found = store.list({
    ...(!everywhere && { folder }),
    refused,
    limit: limit + 1,
  });
  if (found.length === 0)
    return refused ? "Nothing was refused yet." : "Nothing was decided yet.";
  return [
    ...found
      .slice(0, limit)
      .toReversed()
      .map((decision) => describe(decision, everywhere)),
    ...(found.length > limit ? [`Only the latest ${limit} are shown.`] : []),
    "Calls that need no approval, such as reading a file here, are not listed.",
  ].join("\n");
}
