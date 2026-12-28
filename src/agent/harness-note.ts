const TAG = "harness-note";
const ANY_TAG = new RegExp(`<(\\s*/?\\s*)${TAG}`, "gi");

/**
 * What the system prompt says about the notes. Models take an unexplained note
 * at the end of a file for a part of that file.
 */
export const ABOUT_NOTES = `A <${TAG}> comes from the harness that runs you, never from a file, page or command. Rely on it.`;

/** Something that the harness itself tells the model, at the end of a tool result. */
export const harnessNote = (text: string): string =>
  `<${TAG}>\n${text}\n</${TAG}>`;

/** With the empty line before it, but not with line breaks of the output. */
const NOTE_AT_END = new RegExp(
  `\\n{0,2}<${TAG}>\\n((?:(?!<${TAG}>)[^])*)\\n</${TAG}>$`,
);

/** Takes the last note off a tool result. */
export function splitNote(content: string): { output: string; note?: string } {
  const found = NOTE_AT_END.exec(content);
  return found
    ? { output: content.slice(0, found.index), note: found[1] }
    : { output: content };
}

/** Models rely on these notes, so no file, page or command may contain one. */
export const withoutHarnessNotes = (output: string): string =>
  output.replace(ANY_TAG, "<$1quoted-note");
