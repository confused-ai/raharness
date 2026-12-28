import { lstat, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { isWithin } from "../paths";
import { hideSecrets, isSensitivePath } from "../secrets";
import { IgnoreRules } from "../tools/ignored";
import type { ToolEffect } from "../tools/tool";
import type { Message } from "../types";
import { withoutHarnessNotes } from "./harness-note";

/** The first is what all agents read, the second what Claude Code reads. */
const FILES = ["AGENTS.md", "CLAUDE.md"];
/** Below this, a cut text says nothing useful. */
const MIN_CHARS = 100;

type Instructions = { file: string; text: string };

/**
 * What the instruction files of a folder say, with paths as seen from `root`.
 * The user is not asked before this is sent, so it must not reveal anything
 * private: a link may only lead to another ordinary file of the project.
 */
export async function readInstructions(
  root: string,
  folder: string,
  maxChars: number,
): Promise<Instructions[]> {
  const found: Instructions[] = [];
  const paths = new Set<string>();
  let room = maxChars;
  for (const name of FILES) {
    if (room < MIN_CHARS) break;
    try {
      const path = await realpath(join(folder, name));
      // One is often a link to the other.
      if (paths.has(path)) continue;
      paths.add(path);
      if (
        !isWithin(root, path) ||
        isSensitivePath(path) ||
        !(await stat(path)).isFile()
      )
        continue;
      const all = hideSecrets(
        await Bun.file(path)
          .slice(0, room * 4)
          .text(),
      )
        // How CLAUDE.md takes in the other file, which is here already.
        .replace(/^[ \t]*@(?:\.\/)?AGENTS\.md[ \t]*$/gm, (line) =>
          found.length > 0 ? "" : line,
        )
        .trim();
      if (!all || found.some(({ text }) => text === all)) continue;
      const file = relative(root, join(folder, name));
      const text =
        all.length > room
          ? `${all.slice(0, room).toWellFormed()}\n[truncated: read ${file} for the rest]`
          : all;
      room -= text.length;
      found.push({ file, text });
    } catch {
      // Not there, or not readable.
    }
  }
  return found;
}

const exists = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false,
  );

async function isInRepository(folder: string): Promise<boolean> {
  for (let at = folder; ; at = dirname(at)) {
    if (await exists(join(at, ".git"))) return true;
    if (at === dirname(at)) return false;
  }
}

/**
 * The folders between `root` and a file whose instructions count, the outermost
 * first. Only for what belongs to the user's project: anyone may have written
 * what lies in a downloaded folder, an installed package or another repository.
 */
async function projectFolders(root: string, path: string): Promise<string[]> {
  const parts = relative(root, dirname(path)).split(sep).filter(Boolean);
  if (parts.length === 0 || !(await isInRepository(root))) return [];
  const folders: string[] = [];
  let rules = await (await IgnoreRules.above(root)).in(root);
  let folder = root;
  for (const part of parts) {
    folder = join(folder, part);
    if (
      part === "node_modules" ||
      rules.ignores(folder, true) ||
      (await exists(join(folder, ".git")))
    )
      return [];
    folders.push(folder);
    rules = await rules.in(folder);
  }
  return folders;
}

const contains = ({ content }: Message, text: string): boolean =>
  typeof content !== "string" &&
  content.some(
    (block) => block.type === "tool_result" && block.content.includes(text),
  );

/**
 * Gives the agent the instructions of a subfolder with the first result from it.
 * They are not in the system prompt: a change of that makes earlier thinking
 * and the provider's cache worthless. One for each step.
 */
export class FolderInstructions {
  private readonly given = new Set<string>();
  private visible?: Message[];
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly maxChars: number,
    /** What the model was sent. What has been removed from that is given again. */
    private readonly messages: () => Message[],
  ) {}

  /** What to tell the agent along with the result of a call, if anything. */
  noteFor(effect: ToolEffect): Promise<string | undefined> {
    // Of files that are read at the same time, the first one gets the notes, in
    // order: the instructions of a folder come before those of a folder in it.
    const note = this.last.then(() => this.findNote(effect));
    this.last = note;
    return note;
  }

  private async findNote(effect: ToolEffect): Promise<string | undefined> {
    if (effect.kind !== "read-file" && effect.kind !== "write-file")
      return undefined;
    try {
      const root = await realpath(process.cwd());
      const path = await realpath(resolve(root, effect.path));
      if (!isWithin(root, path)) return undefined;
      const notes: string[] = [];
      let room = this.maxChars;
      for (const folder of await projectFolders(root, path)) {
        const found = await readInstructions(root, folder, room);
        for (const { file, text } of found) {
          // The agent has just read or written these itself.
          if (dirname(path) === folder && basename(path) === basename(file))
            continue;
          const note = `The project's instructions for files in ${relative(root, folder)}, from ${file}. Where they differ from those for the whole project, follow these:\n${withoutHarnessNotes(text)}`;
          if (this.isKnown(note)) continue;
          this.given.add(note);
          notes.push(note);
          room -= text.length;
        }
      }
      return notes.length > 0 ? notes.join("\n\n") : undefined;
    } catch {
      return undefined;
    }
  }

  private isKnown(note: string): boolean {
    if (this.given.has(note)) return true;
    this.visible ??= this.messages();
    return this.visible.some((message) => contains(message, note));
  }
}
