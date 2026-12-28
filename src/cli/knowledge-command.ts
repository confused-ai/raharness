import type { Knowledge } from "../knowledge/knowledge";
import { ago } from "../knowledge/reuse-note";
import { printable } from "../printable";

const MAX_LISTED = 30;
const MAX_INTENT_CHARS = 100;

/** Lists or clears what agents know from earlier work. Undefined for other input. */
export function knowledgeCommand(
  input: string,
  knowledge: Knowledge | undefined,
): string | undefined {
  const [name, ...rest] = input.trim().toLowerCase().split(/\s+/);
  if (name !== "/knowledge") return undefined;
  if (!knowledge) return "Earlier results are not available.";
  const argument = rest.join(" ");
  if (argument === "clear") {
    const count = knowledge.clear();
    return `Cleared ${count} result${count === 1 ? "" : "s"}, of all folders.`;
  }
  if (argument) return "Use /knowledge to list, or /knowledge clear.";
  const known = knowledge.list(process.cwd());
  if (known.length === 0)
    return "Nothing yet. Results of agents, web pages and longer commands are kept for a while, so that no agent has to do the same again.";
  const lines = known
    .slice(0, MAX_LISTED)
    .map(({ source, intent, ...info }) => {
      const uses = info.uses > 0 ? `, used again ${info.uses}×` : "";
      return `- ${printable(source)}: ${printable(intent, MAX_INTENT_CHARS)} (${ago(Date.now() - info.createdAt)}${uses})`;
    });
  const more = known.length - lines.length;
  return [
    "Used instead of doing the same again, while nothing that they depend on has changed:",
    ...lines,
    ...(more > 0 ? [`… and ${more} more`] : []),
    "/knowledge clear deletes them.",
  ].join("\n");
}
