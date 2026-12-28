import type { Key } from "ink";
import { withoutControls } from "../../printable";
import { emptyDraft, insert, move, remove, type Draft } from "./editor";

/** How long no key must be pressed before keys count as an answer. */
const QUIET_MS = 300;

/** `text` is what the user wrote with the last choice. */
export type Answer = { choice: number; text: string };

type Options = {
  title: string;
  reason?: string;
  /** The last one comes with a field, for what to do instead. */
  choices: string[];
  /** Someone in the middle of typing must choose, not just press Enter. */
  preselect: boolean;
  now?: number;
};

/** A question that takes the place of the input box. */
export class Question {
  readonly title: string;
  readonly reason: string;
  readonly choices: string[];
  /** Undefined until the user chooses, if nothing is preselected. */
  selected: number | undefined;
  feedback: Draft = emptyDraft;
  private lastKey: number;
  private takesKeys = false;

  constructor({ title, reason = "", choices, preselect, now }: Options) {
    this.title = title;
    this.reason = reason;
    this.choices = choices;
    this.selected = preselect ? 0 : undefined;
    this.lastKey = now ?? performance.now();
  }

  get isWriting(): boolean {
    return this.selected === this.choices.length - 1;
  }

  paste(text: string): void {
    if (this.takesKeys && this.isWriting) this.write(text);
  }

  /**
   * Keys that were meant for the input box must not answer the question. So
   * they count only after a pause, and typed text takes the preselection away:
   * the Enter key that ends it would say yes otherwise.
   */
  key(input: string, key: Key, now = performance.now()): Answer | undefined {
    const waited = now - this.lastKey;
    this.lastKey = now;
    this.takesKeys ||= waited >= QUIET_MS;
    if (!this.takesKeys) return this.ignoreTyping();

    if (key.upArrow || (key.tab && key.shift))
      this.choose((this.selected ?? this.choices.length) - 1);
    else if (key.downArrow || key.tab) this.choose((this.selected ?? -1) + 1);
    else if (key.return) return this.answer();
    else if (this.isWriting) this.edit(input, key);
    else if (/^[1-9]$/.test(input) && Number(input) <= this.choices.length) {
      this.selected = Number(input) - 1;
      // The last one first lets the user say what to do instead.
      if (!this.isWriting) return this.answer();
    } else if (input) return this.ignoreTyping();
    return undefined;
  }

  private ignoreTyping(): undefined {
    this.takesKeys = false;
    this.selected = undefined;
  }

  private choose(index: number): void {
    this.selected = (index + this.choices.length) % this.choices.length;
  }

  private answer(): Answer | undefined {
    if (this.selected === undefined) return undefined;
    const text = this.isWriting ? this.feedback.text.trim() : "";
    return { choice: this.selected, text };
  }

  private edit(input: string, key: Key): void {
    if (key.backspace) this.feedback = remove(this.feedback, "left");
    else if (key.delete) this.feedback = remove(this.feedback, "right");
    else if (key.leftArrow) this.feedback = move(this.feedback, "left");
    else if (key.rightArrow) this.feedback = move(this.feedback, "right");
    else if (!key.ctrl && !key.meta) this.write(input);
  }

  private write(text: string): void {
    const line = withoutControls(text).replace(/\s+/g, " ");
    this.feedback = insert(this.feedback, line);
  }
}
