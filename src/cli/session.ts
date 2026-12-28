import { realpathSync } from "node:fs";
import { harnessNote } from "../agent/harness-note";
import { newConversation, startsTurn } from "../agent/history";
import { withoutNotes } from "../agent/notes";
import { withoutGoalRules } from "../agent/own-messages";
import { errorMessage } from "../errors";
import { logEvent } from "../logger";
import { messageText } from "../message-text";
import { printable, withoutControls } from "../printable";
import type { StepJournal } from "../agent/turn";
import {
  isScheduled,
  type SessionInfo,
  type SessionMatch,
  type SessionStore,
} from "../storage/session-store";
import {
  ChangedElsewhere,
  dropUndoPoints,
  wasInterrupted,
  type UndoPoint,
} from "../storage/transcript";
import { placeOf } from "../storage/earlier-work-note";
import { similarWork, type SavedWork } from "../storage/work-notes";
import { KnownFiles } from "../tools/known-files";
import { ToolLoader } from "../tools/tool-index";
import type { PastConversations } from "../tools/search-conversations";
import type { Conversation, Message } from "../types";
import { addUsage, noUsage, usageSince, type Usage } from "../usage";
import type { Choice } from "./commands";

const LISTED_SESSIONS = 20;
const FOUND_SESSIONS = 10;
const MAX_PASSAGE_CHARS = 160;
const WENT_BACK = harnessNote(
  "The user went back to this point of an earlier conversation. Files may have changed since then, also through what you did later: read them again before you rely on what you know of them.",
);
/** Conversations whose messages can be searched and sent again. */
const SEARCHED_SESSIONS = 10;

const usedTools = ({ messages }: Conversation): string[] =>
  messages.flatMap(({ role, content }) =>
    role === "assistant"
      ? content.flatMap((block) =>
          block.type === "tool_use" ? [block.name] : [],
        )
      : [],
  );

/** The current conversation, and the commands that switch between saved ones. */
export class Session implements PastConversations {
  conversation: Conversation = newConversation();
  /** Which files the model has read in it since it was opened. */
  files = new KnownFiles();
  /** Which tools of MCP servers and plugins it needs, if not all are sent. */
  tools = new ToolLoader();
  /** What the agent should hear with the next message. */
  note: string | undefined;
  /** What the user wrote since this conversation was opened. */
  typed: string[] = [];
  /** Whether a skill was written from this conversation, or tried to. */
  hasLearned = false;
  /** Those that came up again and that a rule was asked for, so that it is once. */
  readonly knownProblems = new Set<string>();
  /** Whether earlier work is looked up. Nobody would see it in a scheduled task. */
  usesWorkNotes = Bun.env.WORK_NOTES?.trim().toLowerCase() !== "off";
  /** Of this conversation, also if it is not saved. */
  id: string = crypto.randomUUID();
  private readonly workspace = realpathSync(process.cwd());
  /** What /sessions last showed, so its numbers keep their meaning. */
  private listed: SessionInfo[] | undefined;
  /** Whether the list was just shown, so that a number alone picks from it. */
  private picking = false;
  private saveFailed = false;
  /** Records the step that runs now, again if the conversation is copied. */
  private startStep: ((store: SessionStore) => void) | undefined;
  /** One for each message that was answered, the latest last. */
  private undoPoints: UndoPoint[] = [];

  constructor(
    private readonly store: SessionStore | undefined,
    private readonly warn: (message: string) => void,
  ) {}

  /** Keeps the conversation going in memory even when it cannot be saved. */
  update(conversation: Conversation): void {
    this.conversation = conversation;
    this.write((store) => store.save(this.id, this.workspace, conversation));
  }

  /** Records steps while their tools run; see `StepJournal`. */
  readonly journal: StepJournal = {
    stepStarted: (conversation) => {
      const start = (store: SessionStore) =>
        store.stepStarted(this.id, this.workspace, conversation);
      this.startStep = start;
      this.write(start);
    },
    toolFinished: (result) => {
      const finish = (store: SessionStore) =>
        store.toolFinished(this.id, result);
      this.write(finish, (store) => {
        // A result alone means nothing in a new transcript.
        this.startStep?.(store);
        finish(store);
      });
    },
  };

  /** Told about each conversation that the user deletes. */
  onDelete: (id: string) => void = () => undefined;

  /** The way back to the conversation as it is now. */
  undoPoint(): UndoPoint {
    const { messages, summary, summarizedCount } = this.conversation;
    return {
      ts: Date.now(),
      messageCount: messages.length,
      typedCount: this.typed.length,
      summary,
      summarizedCount,
    };
  }

  /** Replaces the point that was added before for the same message. */
  addUndoPoint(point: UndoPoint): void {
    dropUndoPoints(this.undoPoints, point.messageCount);
    this.undoPoints.push(point);
    this.write((store) => {
      try {
        store.addUndoPoint(this.id, point);
      } catch (error) {
        // The next save makes a copy, with all points.
        if (!(error instanceof ChangedElsewhere)) throw error;
      }
    });
  }

  get lastUndoPoint(): UndoPoint | undefined {
    return this.undoPoints.at(-1);
  }

  /** Takes back all messages since a point. What they used stays counted. */
  goBackTo(point: UndoPoint): void {
    const { messageCount, typedCount, summary, summarizedCount } = point;
    dropUndoPoints(this.undoPoints, messageCount);
    // What was taken back no longer tells what the user wants.
    this.typed.length = Math.min(this.typed.length, typedCount);
    // The model no longer knows what it has read since.
    this.files = new KnownFiles();
    this.note = undefined;
    this.update({
      ...this.conversation,
      messages: this.conversation.messages.slice(0, messageCount),
      summary,
      summarizedCount,
      thinkingFrom: messageCount,
    });
  }

  /** `copy` writes all that a new transcript needs, if it is not the same. */
  private write(
    action: (store: SessionStore) => void,
    copy: (store: SessionStore) => void = action,
  ): void {
    if (!this.store || this.saveFailed) return;
    try {
      try {
        action(this.store);
      } catch (error) {
        if (!(error instanceof ChangedElsewhere)) throw error;
        // Two harnesses continued it, so each goes on in its own conversation.
        this.id = crypto.randomUUID();
        copy(this.store);
        for (const point of this.undoPoints)
          this.store.addUndoPoint(this.id, point);
        this.warn(
          "This conversation was also continued in another harness, so this one is now saved as a separate copy.",
        );
      }
    } catch (error) {
      this.saveFailed = true;
      this.warn(
        `Could not save this conversation; new messages are kept in memory only. ${errorMessage(error)}`,
      );
    }
  }

  /** Adds what was spent for this conversation, but outside its turns. */
  addUsageSince(before: Usage, after: Usage): void {
    this.update({
      ...this.conversation,
      usage: addUsage(this.conversation.usage, usageSince(before, after)),
    });
  }

  /** Saved thinking is only valid for the model and tools that produced it. */
  agentChanged(): void {
    this.conversation = {
      ...this.conversation,
      thinkingFrom: this.conversation.messages.length,
    };
  }

  /** Of this conversation, if it can be opened again after a restart. */
  get savedId(): string | undefined {
    const isSaved =
      this.store && !this.saveFailed && this.conversation.messages.length > 0;
    return isSaved ? this.id : undefined;
  }

  /** The numbers that /resume and /delete take, for the command menu. */
  choices(): Choice[] {
    this.listed = this.own();
    return this.listed.map((session, index) => ({
      value: String(index + 1),
      description: `${session.title} - ${this.details(session)}`,
    }));
  }

  /** This folder's conversations, without those of tasks that ran by themselves. */
  private own(): SessionInfo[] {
    const all = this.store?.list(this.workspace) ?? [];
    return all.filter((session) => !isScheduled(session));
  }

  /** The user's messages with the numbers that /fork takes, the latest first. */
  messageChoices(): Choice[] {
    return this.requests()
      .map(({ text }, index) => ({
        value: String(index + 1),
        description: `before: ${printable(text)}`,
      }))
      .toReversed();
  }

  /** What the user wrote in this conversation, and where. */
  private requests(): { position: number; text: string }[] {
    return this.conversation.messages.flatMap((message, position) =>
      startsTurn(message)
        ? [{ position, text: withoutNotes(messageText(message)).trim() }]
        : [],
    );
  }

  /** What the user wrote in this folder's latest conversations, oldest first. */
  earlierMessages(): string[] {
    const { store } = this;
    if (!store) return [];
    return this.own()
      .filter(({ id }) => id !== this.id)
      .slice(0, SEARCHED_SESSIONS)
      .toReversed()
      .flatMap(({ id }) => {
        try {
          return store.load(id).messages;
        } catch {
          return [];
        }
      })
      .filter(startsTurn)
      .map((message) =>
        withoutControls(withoutNotes(messageText(message))).trim(),
      )
      .filter(Boolean);
  }

  /**
   * Conversations of this folder in which the words were written. Of this one,
   * only what the model no longer sees because it was summarized.
   */
  search(text: string): SessionMatch[] {
    const end = this.conversation.summarizedCount;
    return this.store?.search(this.workspace, text, { id: this.id, end }) ?? [];
  }

  /** The messages of a conversation of this folder, by the start of its id. */
  read(id: string): Message[] | undefined {
    const [found, ...others] = (this.store?.list(this.workspace) ?? []).filter(
      (session) => session.id.startsWith(id.toLowerCase()),
    );
    if (!found || others.length > 0) return undefined;
    return found.id === this.id
      ? this.conversation.messages
      : this.store?.load(found.id).messages;
  }

  /** Notes on the work in other conversations of this folder, the latest first. */
  otherWork(): SavedWork[] {
    if (!this.store || !this.usesWorkNotes) return [];
    try {
      return this.store.workNotes(this.workspace, { except: this.id });
    } catch (error) {
      // Work goes on without them.
      logEvent("warn", "work_notes.failed", "harness", {
        error: errorMessage(error),
      });
      return [];
    }
  }

  /** Similar work from other conversations that `earlier` does not tell about. */
  similarWork(message: string, earlier: Message[]): SavedWork[] {
    const said = earlier.filter(startsTurn).map(messageText);
    // A copy has the same messages as the conversation that it comes from.
    const asked = new Set(
      said.map((text) =>
        withoutGoalRules(withoutNotes(text).trim()).replace(/\s+/g, " ").trim(),
      ),
    );
    return similarWork(message, this.otherWork()).filter(
      (work) =>
        !asked.has(work.note.request) &&
        !said.some((text) => text.includes(placeOf(work))),
    );
  }

  /** All that is noted of the work in this folder, for the user to see. */
  allWork(): SavedWork[] {
    return this.store?.workNotes(this.workspace, { maxMs: Infinity }) ?? [];
  }

  /** Runs a slash command. Returns undefined if the input is not one. */
  command(input: string): string | undefined {
    const picking = this.picking;
    this.picking = false;
    if (picking && /^\d+$/.test(input)) {
      // After a wrong number, the next one still picks.
      this.picking = !this.pick(input);
      return this.resume(input);
    }
    const [, words] = /^\/search(?:\s+([^]*))?$/i.exec(input) ?? [];
    if (words !== undefined || /^\/search$/i.test(input))
      return this.listFound(words ?? "");
    const [name, argument, ...rest] = input.split(/\s+/);
    if (rest.length > 0) return undefined;
    switch (name.toLowerCase()) {
      case "/new":
      case "/clear":
        this.open(crypto.randomUUID(), newConversation());
        return "Started a new conversation.";
      case "/sessions":
        return this.list(argument?.toLowerCase() === "all");
      case "/resume":
        return this.resume(argument);
      case "/fork":
        return this.fork(argument);
      case "/delete":
        return this.delete(argument);
      default:
        return undefined;
    }
  }

  private open(
    id: string,
    conversation: Conversation,
    undoPoints: UndoPoint[] = [],
  ): void {
    this.id = id;
    this.conversation = conversation;
    this.undoPoints = undoPoints;
    this.files = new KnownFiles();
    this.tools = new ToolLoader(usedTools(conversation));
    this.note = undefined;
    this.typed = [];
    this.hasLearned = false;
    this.knownProblems.clear();
    this.saveFailed = false;
  }

  private list(all: boolean): string {
    if (!this.store) return "Saved conversations are not available.";
    const every = this.store.list(this.workspace);
    this.listed = all ? every : this.own();
    if (every.length === 0) return "No saved conversations yet.";
    const shown = all ? this.listed : this.listed.slice(0, LISTED_SESSIONS);
    const older = this.listed.length - shown.length;
    const scheduled = every.length - this.listed.length;
    const lines = shown.map(
      (session, index) =>
        `${index + 1}. ${session.title} - ${this.details(session)}`,
    );
    const hidden = [
      ...(older > 0 ? [`${older} older`] : []),
      ...(scheduled > 0 ? [`${scheduled} of scheduled tasks`] : []),
    ].join(" and ");
    if (hidden)
      lines.push(`${hidden} not shown. Use /sessions all to see them.`);
    if (shown.length > 0)
      lines.push("Type a number to open that conversation.");
    this.picking = shown.length > 0;
    return lines.join("\n");
  }

  private listFound(text: string): string {
    if (!this.store) return "Saved conversations are not available.";
    if (!text.trim()) return "Say what to look for, for example: /search login";
    const found = this.search(text);
    if (found.length === 0)
      return "No conversation of this folder has these words.";
    this.listed = found.slice(0, FOUND_SESSIONS);
    this.picking = true;
    return [
      ...found
        .slice(0, FOUND_SESSIONS)
        .flatMap((session, index) => [
          `${index + 1}. ${session.title} - ${this.details(session)}`,
          `   ${session.passages[0].role === "user" ? "You" : "Assistant"}: ${printable(session.passages[0].text, MAX_PASSAGE_CHARS)}`,
        ]),
      "Type a number to open that conversation.",
    ].join("\n");
  }

  private details({
    id,
    branch,
    updatedAt,
    messageCount,
  }: SessionInfo): string {
    const onBranch = branch ? `, on ${branch}` : "";
    const current = id === this.id ? " (current)" : "";
    return `${new Date(updatedAt).toLocaleString()}, ${messageCount} messages${onBranch}${current}`;
  }

  private pick(argument: string): SessionInfo | undefined {
    if (!/^\d+$/.test(argument))
      return this.store
        ?.list(this.workspace)
        .find(({ id }) => id === argument.toLowerCase());
    this.listed ??= this.own();
    return this.listed[Number(argument) - 1];
  }

  private resume(argument?: string): string {
    if (!this.store) return "Saved conversations are not available.";
    const session = argument
      ? this.pick(argument)
      : this.own().find(({ id }) => id !== this.id);
    if (!session) {
      if (!argument) return "No other saved conversation for this folder.";
      return /^\d+$/.test(argument)
        ? "No conversation with that number. Use /sessions to list them."
        : "No such conversation in this folder. Use /sessions to list them.";
    }
    try {
      const { conversation, undoPoints } = this.store.open(session.id);
      this.open(session.id, conversation, undoPoints);
    } catch (error) {
      return errorMessage(error);
    }
    const resumed = `Resumed: ${session.title} (${session.messageCount} messages)`;
    return wasInterrupted(this.conversation)
      ? `${resumed}\nThe harness stopped here while tools were running, so some results are unknown. Send a message to continue; the assistant knows about it.`
      : resumed;
  }

  /**
   * Goes on in a copy, which ends before the user's message with the given
   * number. The conversation itself stays as it is.
   */
  private fork(argument?: string): string {
    const { messages, summary, summarizedCount } = this.conversation;
    if (messages.length === 0) return "There is nothing to copy yet.";
    if (!this.savedId)
      return "This conversation is not saved, so it would be lost.";
    const request = argument
      ? this.requests()[/^\d+$/.test(argument) ? Number(argument) - 1 : -1]
      : undefined;
    if (argument && !request)
      return `Give the number of one of your messages, from 1 to ${this.requests().length}, for example: /fork 2`;

    const end = request?.position ?? messages.length;
    // A later summary tells what is not in the copy, so an earlier one is used.
    const summaryThen =
      end >= summarizedCount
        ? { summary, summarizedCount }
        : this.undoPoints.find(({ messageCount }) => messageCount === end);
    const undoPoints = this.undoPoints.slice();
    dropUndoPoints(undoPoints, end);
    this.open(
      crypto.randomUUID(),
      {
        ...this.conversation,
        messages: messages.slice(0, end),
        summary: summaryThen?.summary,
        summarizedCount: summaryThen?.summarizedCount ?? 0,
        ...(request && { thinkingFrom: end }),
        usage: noUsage(),
        copiedCount: end,
      },
      undoPoints,
    );
    const stays = "The earlier one stays as it is: /resume goes back to it.";
    if (end > 0)
      this.write((store) => {
        store.save(this.id, this.workspace, this.conversation);
        for (const point of undoPoints) store.addUndoPoint(this.id, point);
      });
    if (!request) return `You are now in a copy of the conversation. ${stays}`;
    if (end > 0) this.note = WENT_BACK;
    return `You are now in a new conversation, which ends before your message "${printable(request.text)}". Files stay as they are now. ${stays}`;
  }

  private delete(argument = ""): string {
    if (!this.store) return "Saved conversations are not available.";
    const session = this.pick(argument);
    if (!session) return "Give a number from /sessions, for example: /delete 2";
    this.store.delete(session.id);
    this.onDelete(session.id);
    this.listed = undefined;
    if (session.id === this.id)
      this.open(crypto.randomUUID(), newConversation());
    return `Deleted: ${session.title}`;
  }
}
