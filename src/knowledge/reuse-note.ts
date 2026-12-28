import type { Basis } from "./basis";
import type { Answer } from "./knowledge";

const UNITS: [name: string, ms: number][] = [
  ["hour", 3_600_000],
  ["minute", 60_000],
  ["second", 1_000],
];

/** Such as "3 minutes ago". */
export function ago(ms: number): string {
  const [name, size] = UNITS.find(([, size]) => ms >= size) ?? UNITS[2];
  const count = Math.max(1, Math.floor(ms / size));
  return `${count} ${name}${count === 1 ? "" : "s"} ago`;
}

const STILL_RIGHT: Record<Basis["kind"], string> = {
  time: "It may have changed since.",
  workspace: "No file of the project has changed since.",
  reads: "The files that it is based on have not changed since.",
};

const START = "Not run again: this result is from ";

/**
 * An answer that was there already, as the agent gets it. The note has only
 * words of the harness: what an earlier agent wrote belongs to the output.
 */
export function reusedAnswer({ result, earlier }: Answer): {
  text: string;
  note?: string;
} {
  if (!earlier) return { text: result };
  const { ageMs, intent, artifacts, basis, isExact } = earlier;
  return {
    text: [
      result,
      ...(isExact ? [] : [`[The task then: ${JSON.stringify(intent)}]`]),
      ...(artifacts.length > 0
        ? [`[Files written then: ${artifacts.join(", ")}]`]
        : []),
    ].join("\n\n"),
    note: `${START}${ago(ageMs)}${isExact ? "" : ", of a task with the same objective"}. ${STILL_RIGHT[basis]} If that is not good enough, send the call again with "fresh": true.`,
  };
}

/** When a result was made, if a note says that it was used again. */
export const reusedFrom = (note: string): string | undefined =>
  note.includes(START)
    ? /^.+? ago/.exec(note.slice(note.indexOf(START) + START.length))?.[0]
    : undefined;
