import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { findProgram, outsidePath } from "../outside-programs";
import { isWithin } from "../paths";

const TIMEOUT_MS = 30_000;
/** One pack is ten times as fast as an object file each, but is never tidied up. */
const MIN_FILES_FOR_PACK = 500;
/** For putting a new store in the place of one that is not complete. */
const MAX_RENAMES = 3;

const CONFIG = {
  "core.compression": "1",
  // Losing the last seconds in a power cut only means that they can't be undone.
  "core.fsync": "none",
  "gc.auto": "0",
};
/** Files are kept byte by byte, whatever the project's own attributes say. */
const ATTRIBUTES = "* -text -eol -filter -ident -working-tree-encoding\n";
/** Too large to keep, and made again by a command. Projects may ignore more. */
const EXCLUDED = [".harness/", "node_modules/", ".venv/", "__pycache__/", ""];

/** On a Mac without developer tools, git only opens a window to install them. */
function hasDeveloperTools(): boolean {
  return Bun.spawnSync(["/usr/bin/xcode-select", "-p"], {
    stdout: "ignore",
    stderr: "ignore",
  }).success;
}

export function findGit(workspace: string): string | undefined {
  const git = findProgram("git", workspace);
  if (git === "/usr/bin/git" && process.platform === "darwin")
    return hasDeveloperTools() ? git : undefined;
  return git;
}

export class GitError extends Error {}

export type GitOptions = {
  /** Which list of files git compares the folder with, and changes. */
  index: string;
  /** Paths for git to read, if the command takes them. */
  paths?: string[];
  /** Another folder than the workspace. */
  folder?: string;
};

const listed = (output: string): string[] => output.split("\0").filter(Boolean);

/**
 * Git with a store of the harness's own. It never sees the project's `.git`:
 * its settings could run programs, and its history belongs to the user.
 */
export class GitStore {
  constructor(
    private readonly git: string,
    private readonly workspace: string,
    readonly folder: string,
  ) {}

  /** Throws if git fails. Returns what it prints. */
  async run(args: string[], options: GitOptions): Promise<string> {
    const { index, paths, folder = this.workspace } = options;
    const child = Bun.spawn([this.git, ...args], {
      cwd: folder,
      // Nothing of the user's git settings or of a surrounding git command.
      env: {
        PATH: outsidePath(this.workspace),
        HOME: process.env.HOME,
        LC_ALL: "C",
        GIT_DIR: this.folder,
        GIT_WORK_TREE: folder,
        GIT_INDEX_FILE: index,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
      stdin: paths
        ? new Blob([paths.map((path) => `${path}\0`).join("")])
        : null,
      stdout: "pipe",
      stderr: "pipe",
      timeout: TIMEOUT_MS,
      killSignal: "SIGKILL",
    });
    const [output, problem, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (child.signalCode)
      throw new Error("Saving the files of this folder takes too long.");
    if (code !== 0)
      throw new GitError(`git ${args[0]} failed: ${problem.trim()}`);
    return output;
  }

  private isComplete(): Promise<boolean> {
    return Bun.file(join(this.folder, "HEAD")).exists();
  }

  /**
   * Makes the store if there is none yet. It gets its name when it is complete:
   * another window may be doing the same, and a crash may come at any time.
   */
  async create(): Promise<void> {
    if (await this.isComplete()) return;
    const draft = this.sibling();
    try {
      await draft.fill();
      await this.replaceWith(draft);
    } finally {
      await rm(draft.folder, { recursive: true, force: true });
    }
  }

  /** Never deletes what has the name: it may be the store of another window. */
  private async replaceWith(draft: GitStore): Promise<void> {
    for (let triesLeft = MAX_RENAMES; ; triesLeft--) {
      try {
        // Fails if there is a folder with files.
        return await rename(draft.folder, this.folder);
      } catch (error) {
        // The other window was faster.
        if (await this.isComplete()) return;
        if (triesLeft === 0) throw error;
        await this.removeIncomplete();
      }
    }
  }

  /** What an earlier version left when it was stopped too soon. */
  private async removeIncomplete(): Promise<void> {
    const old = this.sibling();
    try {
      await rename(this.folder, old.folder);
      // Since we looked, another window may have put its own there.
      if (await old.isComplete()) await rename(old.folder, this.folder);
    } catch {
      // Another window has moved it already, or has put a new one there.
    }
    await rm(old.folder, { recursive: true, force: true });
  }

  private sibling(): GitStore {
    const folder = `${this.folder}-${crypto.randomUUID()}`;
    return new GitStore(this.git, this.workspace, folder);
  }

  private async fill(): Promise<void> {
    await mkdir(join(this.folder, "info"), { recursive: true, mode: 0o700 });
    await writeFile(join(this.folder, "info/attributes"), ATTRIBUTES);
    await writeFile(join(this.folder, "info/exclude"), EXCLUDED.join("\n"));
    // Lets it be tidied up later, whatever happens now.
    await writeFile(join(this.folder, "used"), "");
    const options = { index: join(this.folder, "index") };
    await this.run(["init", "--quiet", "--template="], options);
    for (const [key, value] of Object.entries(CONFIG))
      await this.run(["config", key, value], options);
  }

  /** Paths that differ from the index. Those of nested git projects end with "/". */
  async changed(options: GitOptions): Promise<string[]> {
    const args = ["ls-files", "-z", "-o", "-m", "-d", "--exclude-standard"];
    return [...new Set(listed(await this.run(args, options)))];
  }

  /** Brings the index up to date with these files, which may be gone. */
  async add(paths: string[], options: GitOptions): Promise<void> {
    const packed = paths.length >= MIN_FILES_FOR_PACK;
    const config = packed ? ["-c", "core.bigFileThreshold=1"] : [];
    await this.run(
      [
        ...config,
        "update-index",
        "--add",
        "--remove",
        "--replace",
        "-z",
        "--stdin",
      ],
      { ...options, paths },
    );
  }

  /** Saves the index as a tree. The same files always give the same id. */
  async writeTree(options: GitOptions): Promise<string> {
    return (await this.run(["write-tree"], options)).trim();
  }
}
