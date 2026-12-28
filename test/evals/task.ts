/** What a check can look at after the agent is done. */
export type Outcome = {
  /** Everything that the agent said at the end. */
  reply: string;
  /** The text of a file, also of a document, or undefined if there is none. */
  read: (path: string) => Promise<string | undefined>;
  /** Puts a file back that the agent may have changed. */
  write: (path: string, content: string) => Promise<void>;
  /** Runs a command in the project. Its output is stdout and stderr together. */
  run: (...command: string[]) => Promise<{ exitCode: number; output: string }>;
  /** Paths of all files, sorted. */
  files: () => Promise<string[]>;
};

export type EvalTask = {
  name: string;
  /** What the task is hard about. */
  about: string;
  /** The project before the agent starts. Documents are given as Markdown. */
  files: Record<string, string>;
  /** What fetch_url returns. Nothing in an eval reaches the network. */
  pages?: Record<string, string>;
  /** What web_search finds. Without it, there is no such tool. */
  search?: { title: string; url: string; text: string }[];
  /** It needs documents or the web, which others may not have in an eval. */
  needsOwnTools?: boolean;
  request: string;
  /** Files that solve it, null for one that is gone. A test uses them to check the check. */
  solution?: Record<string, string | null>;
  /** Says what is wrong, or returns undefined if the task is solved. */
  check: (outcome: Outcome) => Promise<string | undefined>;
};

export const lines = (count: number, line: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => line(index)).join("\n") + "\n";

/** Runs tests that the agent did not see, next to what it has changed. */
export async function hiddenTest(
  { run }: Outcome,
  code: string,
): Promise<string | undefined> {
  const { exitCode, output } = await run("bun", "-e", code);
  return exitCode === 0 ? undefined : output.trim().slice(-300);
}
