import type { Key } from "ink";
import { withoutControls } from "../../printable";
import { errorMessage } from "../../errors";
import type { Attachment } from "../../types";
import {
  droppedFiles,
  isFile,
  labelOf,
  loadFile,
  ONLY_ATTACHED,
  readClipboard,
  workspacePath,
  type Clipboard,
  type LoadedFile,
} from "../attachments";
import type { Command } from "../commands";
import { PasteFilter } from "../paste-filter";
import type { UserText } from "../view";
import {
  historyItems,
  menuItems,
  typedCommand,
  typedFile,
  type MenuItem,
} from "./completion";
import {
  draftOf,
  emptyDraft,
  insert,
  move,
  moveRow,
  remove,
  type Draft,
  type Movement,
} from "./editor";

/** A message as it is shown, and with everything pasted filled in. */
export type Sent = UserText & { shown: string };

const ATTACHED_LABEL = /\[(?:Image|PDF|File) #\d+(?:: [^[\]\n]*)?\]/g;
/** A mentioned file that only an attachment can show to the model. */
const MENTIONED_FILE = /(?<=^|\s)@(\S+)/g;

/** The input box: its text, its history, and the menu of commands and files. */
export class Prompt {
  draft: Draft = emptyDraft;
  menu: MenuItem[] = [];
  selected = 0;
  showsShortcuts = false;
  commands: Command[] = [];
  /** The names of the parts of what is being made, to be named with #. */
  parts: string[] = [];

  private readonly pastes = new PasteFilter();
  /** Everything attached so far, as earlier messages can be sent again. */
  private readonly attached = new Map<string, Attachment>();
  private history: string[] = [];
  /** Position in the history; its length stands for the new, unsent text. */
  private position = 0;
  private unsent = "";
  /** The text as it was before the search, while earlier messages are searched. */
  private beforeSearch: Draft | undefined;
  private files: string[] = [];
  private filesAreFresh = false;
  /** The command whose choices were loaded last, until another text is typed. */
  private loadedCommand: string | undefined;

  constructor(
    private readonly findFiles: () => Promise<string[]>,
    private readonly changed: () => void,
    /** Tells the user why something did not work. */
    private readonly say: (text: string) => void = () => {},
    private readonly clipboard: () => Clipboard = readClipboard,
  ) {}

  /** Whether the text is what to look for in earlier messages. */
  get isSearching(): boolean {
    return this.beforeSearch !== undefined;
  }

  /** Whether the Escape key closes something here. */
  get canClose(): boolean {
    return this.isSearching || this.menu.length > 0;
  }

  get isEmpty(): boolean {
    return this.draft.text === "";
  }

  /** Replaces the text, for example by a message that was not sent after all. */
  set(text: string): void {
    this.edit(draftOf(text));
  }

  remember(text: string): void {
    if (text !== this.history.at(-1)) this.history.push(text);
    this.position = this.history.length;
  }

  /** Puts messages of other conversations before those of this one. */
  rememberEarlier(texts: string[]): void {
    this.history = [...texts, ...this.history];
    this.position += texts.length;
  }

  /** Terminals paste the path of a file that is dropped on them. */
  paste(text: string): void {
    // Some paste nothing when what was copied is not a text.
    if (text === "") return this.pasteClipboard();
    const files = this.isSearching ? undefined : droppedFiles(text);
    if (files) this.insertApart(files.map((path) => this.addFile(path)));
    else this.edit(insert(this.draft, this.pastes.label(text)));
  }

  private pasteClipboard(): void {
    if (this.isSearching) return;
    try {
      const { paths, image } = this.clipboard();
      const parts = paths.map((path) => this.addFile(path));
      if (image) parts.push(this.attach(image));
      if (parts.length > 0) this.insertApart(parts);
      else this.say("No copied image or file was found.");
    } catch (error) {
      this.say(`The clipboard could not be used: ${errorMessage(error)}`);
    }
  }

  private insertApart(parts: string[]): void {
    const before = this.draft.text.slice(0, this.draft.cursor);
    const space = /\S$/.test(before) ? " " : "";
    this.edit(insert(this.draft, `${space}${parts.join(" ")} `));
  }

  /** Returns what stands for the file: a label, or its path. */
  private addFile(path: string): string {
    try {
      return workspacePath(path) ?? this.attach(loadFile(path), path);
    } catch (error) {
      this.say(`Only the path was added: ${errorMessage(error)}.`);
      return withoutControls(path);
    }
  }

  private attach(file: LoadedFile, path?: string): string {
    const label = labelOf(file, this.attached.size + 1);
    this.attached.set(label, { label, path, ...file.content });
    return label;
  }

  private attachmentsIn(shown: string): Attachment[] {
    const labels = new Set(shown.match(ATTACHED_LABEL) ?? []);
    const pasted = [...labels].flatMap(
      (label) => this.attached.get(label) ?? [],
    );
    const mentioned = new Set(
      Array.from(shown.matchAll(MENTIONED_FILE), ([, path]) => path).filter(
        (path) => ONLY_ATTACHED.test(path) && isFile(path),
      ),
    );
    return [
      ...pasted,
      ...[...mentioned].flatMap((path) => {
        try {
          return [{ label: `@${path}`, ...loadFile(path).content }];
        } catch (error) {
          this.say(`${path} was not attached: ${errorMessage(error)}.`);
          return [];
        }
      }),
    ];
  }

  /** Handles a key. Returns the message if the key sends it. */
  key(input: string, key: Key, width: number): Sent | undefined {
    const hadShortcuts = this.showsShortcuts;
    this.showsShortcuts = false;

    if (key.return) return this.enter(key.shift || key.meta);
    if (key.escape) this.close();
    else if (key.tab) this.choose();
    else if (key.upArrow) this.vertical(-1, width);
    else if (key.downArrow) this.vertical(1, width);
    else if (key.backspace)
      this.edit(remove(this.draft, key.meta || key.ctrl ? "wordLeft" : "left"));
    else if (key.delete)
      this.edit(
        remove(this.draft, key.meta || key.ctrl ? "wordRight" : "right"),
      );
    else if (key.home) this.move("lineStart");
    else if (key.end) this.move("lineEnd");
    else if (key.leftArrow)
      this.move(key.meta || key.ctrl ? "wordLeft" : "left");
    else if (key.rightArrow)
      this.move(key.meta || key.ctrl ? "wordRight" : "right");
    else if (key.ctrl) this.controlKey(input);
    else if (key.meta) this.metaKey(input);
    else if (input === "?" && this.isEmpty) this.showsShortcuts = !hadShortcuts;
    else return this.typed(input);
    return undefined;
  }

  private close(): void {
    if (this.beforeSearch) this.endSearch(this.beforeSearch);
    else this.menu = [];
  }

  private startSearch(): void {
    this.beforeSearch ??= this.draft;
    this.edit(emptyDraft);
  }

  private endSearch(draft: Draft): void {
    this.beforeSearch = undefined;
    this.edit(draft);
    this.menu = [];
  }

  private controlKey(letter: string): void {
    switch (letter) {
      case "a":
        return this.move("lineStart");
      case "e":
        return this.move("lineEnd");
      case "b":
        return this.move("left");
      case "f":
        return this.move("right");
      case "d":
        return this.edit(remove(this.draft, "right"));
      case "h":
        return this.edit(remove(this.draft, "left"));
      case "j":
        return this.edit(insert(this.draft, "\n"));
      case "k":
        return this.edit(remove(this.draft, "lineEnd"));
      case "r":
        return this.startSearch();
      case "v":
        return this.pasteClipboard();
      case "u":
        return this.edit(remove(this.draft, "lineStart"));
      case "w":
        return this.edit(remove(this.draft, "wordLeft"));
    }
  }

  private metaKey(letter: string): void {
    if (letter === "b") this.move("wordLeft");
    else if (letter === "f") this.move("wordRight");
    else if (letter === "d") this.edit(remove(this.draft, "wordRight"));
  }

  /** Several keys can arrive at once, even with the Enter key at the end. */
  private typed(input: string): Sent | undefined {
    if (input === "\n") {
      this.edit(insert(this.draft, "\n"));
      return undefined;
    }
    const body = input.replace(/(?<![\r\n])[\r\n]+$/, "");
    // Some terminals do not mark what is pasted or dropped on them.
    const isPaste = /[\r\n]/.test(body) || droppedFiles(body) !== undefined;
    if (isPaste) this.paste(body);
    else
      for (const part of body.split(/([\u0001-\u001a])/))
        if (/^[\u0001-\u001a]$/.test(part))
          this.controlKey(String.fromCharCode(part.charCodeAt(0) + 96));
        else if (part) this.edit(insert(this.draft, withoutControls(part)));
    return body.length < input.length ? this.enter(false) : undefined;
  }

  private enter(startsNewLine: boolean): Sent | undefined {
    if (this.isSearching) {
      this.choose();
      return undefined;
    }
    const { text, cursor } = this.draft;
    if (!startsNewLine && text[cursor - 1] === "\\") {
      this.edit(insert(remove(this.draft, "left"), "\n"));
      return undefined;
    }
    if (startsNewLine) {
      this.edit(insert(this.draft, "\n"));
      return undefined;
    }
    if (this.menu.length > 0 && !this.choose()) return undefined;
    return this.send();
  }

  /** Puts the selected menu item in the text. Returns whether it can be sent. */
  private choose(): boolean {
    const item = this.menu[this.selected];
    if (!item) return false;
    if (this.isSearching) {
      this.endSearch(item.draft);
      return false;
    }
    this.edit(item.draft);
    if (item.sends) this.menu = [];
    return item.sends;
  }

  /** Takes the text out of the box, to send it. */
  send(): Sent | undefined {
    const shown = this.draft.text.trim();
    if (!shown) return undefined;
    this.remember(shown);
    this.edit(emptyDraft);
    return {
      shown,
      text: this.pastes.expand(shown),
      attachments: this.attachmentsIn(shown),
    };
  }

  private vertical(direction: -1 | 1, width: number): void {
    if (this.menu.length > 0) {
      const count = this.menu.length;
      this.selected = (this.selected + direction + count) % count;
      return;
    }
    const moved = moveRow(this.draft, direction, width);
    if (moved) this.draft = moved;
    else if (!this.isSearching) this.browse(direction);
  }

  private browse(direction: -1 | 1): void {
    const next = this.position + direction;
    if (next < 0 || next > this.history.length) return;
    if (this.position === this.history.length) this.unsent = this.draft.text;
    this.position = next;
    // Without the menu, which would take over the arrow keys.
    this.draft = draftOf(this.history[next] ?? this.unsent);
    this.menu = [];
  }

  private move(movement: Movement): void {
    this.draft = move(this.draft, movement);
    this.updateMenu();
  }

  private edit(draft: Draft): void {
    this.draft = draft;
    this.position = this.history.length;
    this.updateMenu();
  }

  private updateMenu(): void {
    if (this.isSearching) {
      this.menu = historyItems(this.history, this.draft.text);
      this.selected = 0;
      return;
    }
    if (typedFile(this.draft) === undefined) this.filesAreFresh = false;
    else if (!this.filesAreFresh) {
      this.filesAreFresh = true;
      void this.loadFiles();
    }
    const command = typedCommand(this.draft, this.commands);
    if (command?.name !== this.loadedCommand) {
      this.loadedCommand = command?.name;
      if (command?.load) void this.loadChoices(command.name, command.load);
    }
    this.menu = menuItems(this.draft, this.commands, this.files, this.parts);
    this.selected = 0;
  }

  private async loadChoices(
    name: string,
    load: () => Promise<void>,
  ): Promise<void> {
    await load().catch(() => {});
    if (this.isSearching || this.menu.length === 0) return; // It was closed.
    if (typedCommand(this.draft, this.commands)?.name !== name) return;
    const chosen = this.menu[this.selected]?.draft.text;
    this.menu = menuItems(this.draft, this.commands, this.files, this.parts);
    // What the user has moved to stays selected.
    const index = this.menu.findIndex(({ draft }) => draft.text === chosen);
    this.selected = Math.max(index, 0);
    this.changed();
  }

  private async loadFiles(): Promise<void> {
    this.files = await this.findFiles().catch(() => []);
    if (this.isSearching || typedFile(this.draft) === undefined) return;
    this.menu = menuItems(this.draft, this.commands, this.files, this.parts);
    this.selected = 0;
    this.changed();
  }
}
