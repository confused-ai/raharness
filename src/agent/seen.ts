import { normalize } from "node:path";
import { pageOf, webAddresses } from "../checks/links";
import type { FileChange } from "../storage/file-history";
import type { Message, ToolUseBlock } from "../types";
import { startsTurn } from "./history";

const WEB_TOOLS = new Set(["web_search", "fetch_url", "use_browser"]);
const WRITING_TOOLS = new Set(["write_file", "edit_file", "create_document"]);

/** What an agent wants to say at the end, and all that it could know it from. */
export type Answer = {
  messages: Message[];
  /** Has the memory and the instructions of the project. */
  system?: string;
  reply: string;
};

/** What came to the agent from outside, as opposed to what it made up itself. */
export type Seen = {
  texts: string[];
  /** Pages that it has opened. */
  opened: Set<string>;
  /** Pages that it knows only from search results. */
  searched: Set<string>;
  /** Pages that anything else has named: the user, a file, another page. */
  named: Set<string>;
  usedWeb: boolean;
  /** It has read or run something, so that its numbers should come from there. */
  hasSources: boolean;
  /** Something that only the model can read, such as a picture. */
  hasPictures: boolean;
  /** The Markdown behind the documents that it made, by path. */
  documents: Map<string, string>;
  /** Files that tools wrote for the last message, for folders without versions. */
  written: FileChange[];
};

type Input = Partial<Record<string, unknown>>;

const textOf = (value: unknown): string =>
  typeof value === "string" ? value : "";

export function seenBy({ messages, system }: Answer): Seen {
  const seen: Seen = {
    texts: system ? [system] : [],
    opened: new Set(),
    searched: new Set(),
    named: new Set(),
    usedWeb: false,
    hasSources: false,
    hasPictures: false,
    documents: new Map(),
    written: [],
  };
  const calls = new Map<string, ToolUseBlock>();
  /** Reading its own work again proves nothing. */
  const written = new Set<string>();
  const add = (text: string, pages: Set<string>): void => {
    seen.texts.push(text);
    for (const address of webAddresses(text)) pages.add(pageOf(address));
  };

  const turnStart = messages.findLastIndex(startsTurn);
  for (const [index, { role, content, ...rest }] of messages.entries()) {
    if ("attachments" in rest && rest.attachments?.length)
      seen.hasPictures = true;
    if (role === "assistant") {
      for (const block of content)
        if (typeof block === "object" && block.type === "tool_use")
          calls.set(block.id, block);
      continue;
    }
    if (typeof content === "string") {
      add(content, seen.named);
      continue;
    }
    for (const block of content) {
      if (block.type === "text") {
        add(block.text, seen.named);
        continue;
      }
      const call = calls.get(block.tool_use_id);
      if (!call || block.is_error) continue;
      const input = (call.input ?? {}) as Input;
      const path = normalize(textOf(input.path) || ".");
      if (WRITING_TOOLS.has(call.name)) {
        if (
          index > turnStart &&
          !seen.written.some((each) => each.path === path)
        )
          seen.written.push({
            path,
            kind: call.name === "edit_file" ? "changed" : "added",
          });
        written.add(path);
        if (call.name === "create_document")
          seen.documents.set(path, textOf(input.content));
        continue;
      }
      if (call.name === "read_file" && written.has(path)) continue;
      seen.hasSources = true;
      if (WEB_TOOLS.has(call.name)) seen.usedWeb = true;
      const address = textOf(input.url);
      if (WEB_TOOLS.has(call.name) && URL.canParse(address))
        seen.opened.add(pageOf(address));
      add(
        block.content,
        call.name === "web_search" ? seen.searched : seen.named,
      );
    }
  }
  return seen;
}
