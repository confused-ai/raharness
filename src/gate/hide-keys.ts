import { Transform } from "node:stream";

/** A key, and what stands for it in the sandbox. Both have the same length. */
export type Swap = { value: string; standIn: string };

export const withKeys = (text: string, swaps: Swap[]): string =>
  swaps.reduce(
    (result, { value, standIn }) => result.replaceAll(standIn, value),
    text,
  );

export const withoutKeys = (text: string, swaps: Swap[]): string =>
  swaps.reduce(
    (result, { value, standIn }) => result.replaceAll(value, standIn),
    text,
  );

/** How much of the end could be the start of a key that goes on in the next part. */
function openEnd(text: string, swaps: Swap[]): number {
  let longest = 0;
  for (const { value } of swaps)
    for (
      let length = Math.min(value.length - 1, text.length);
      length > longest;
      length--
    )
      if (text.endsWith(value.slice(0, length))) longest = length;
  return longest;
}

/**
 * Takes the keys out of what a site answers: some repeat what they were sent.
 * It waits only for what may be a key, so that other text arrives at once.
 */
export function hideKeys(swaps: Swap[]): Transform {
  let rest = "";
  // One character for each byte, whatever the text is made of.
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const text = withoutKeys(rest + chunk.toString("latin1"), swaps);
      const end = text.length - openEnd(text, swaps);
      rest = text.slice(end);
      done(null, Buffer.from(text.slice(0, end), "latin1"));
    },
    flush(done) {
      done(null, Buffer.from(rest, "latin1"));
    },
  });
}
