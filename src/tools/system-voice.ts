import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findProgram } from "../outside-programs";

/** Reads a text aloud into a WAV file on this computer, for free. */
export type SystemVoice = (
  text: string,
  options: { voice?: string; signal: AbortSignal },
) => Promise<Uint8Array>;

/** The voice that macOS has. Undefined on other systems. */
export function systemVoice(): SystemVoice | undefined {
  const program =
    process.platform === "darwin" ? findProgram("say") : undefined;
  if (!program) return undefined;
  return async (text, { voice, signal }) => {
    const folder = await mkdtemp(join(tmpdir(), "raharness-"));
    try {
      const spoken = join(folder, "text.txt");
      const target = join(folder, "voice.wav");
      await writeFile(spoken, text);
      const saying = Bun.spawn(
        [
          program,
          ...(voice ? ["-v", voice] : []),
          ...["-f", spoken, "-o", target],
          ...["--file-format=WAVE", "--data-format=LEI16@24000"],
        ],
        { stdin: "ignore", stdout: "ignore", stderr: "pipe", signal },
      );
      const [problem] = await Promise.all([
        new Response(saying.stderr).text(),
        saying.exited,
      ]);
      signal.throwIfAborted();
      const file = Bun.file(target);
      if (saying.exitCode !== 0 || !(await file.exists()))
        throw new Error(
          `The voice of this computer failed: ${problem.trim() || `exit code ${saying.exitCode}`}`,
        );
      return await file.bytes();
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  };
}
