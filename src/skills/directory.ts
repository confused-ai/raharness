import { z } from "zod";

/** The open directory of agent skills. Everybody can publish there. */
const DIRECTORY = "https://www.skills.sh";
const TIMEOUT_MS = 15_000;

/** Not each entry is on GitHub, and only those can be added. */
const entry = z.object({
  source: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  skillId: z.string().regex(/^[\w.:-]+$/),
  installs: z.number().catch(0),
});
export type DirectoryEntry = z.infer<typeof entry>;

const answer = z.object({ skills: z.array(z.unknown()) });

/** Skills that others published. Without words: those installed most. */
export async function searchDirectory(
  words: string,
  signal: AbortSignal,
  address = DIRECTORY,
): Promise<DirectoryEntry[]> {
  const url = words
    ? `${address}/api/search?q=${encodeURIComponent(words)}&limit=30`
    : `${address}/api/skills/all-time/0`;
  const ask = () =>
    fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
  let response = await ask();
  // It fails now and then, and works a moment later.
  if (response.status >= 500) response = await ask();
  if (!response.ok)
    throw new Error(
      `skills.sh does not answer (HTTP ${response.status}). Try again later, or name the repository: /skills add owner/repository`,
    );
  const { success, data } = answer.safeParse(
    await response.json().catch(() => undefined),
  );
  if (!success) throw new Error("skills.sh answered something unexpected.");
  return (
    data.skills
      .flatMap((each) => entry.safeParse(each).data ?? [])
      // Many are copies of others, which hardly anybody uses.
      .sort((one, other) => other.installs - one.installs)
  );
}
