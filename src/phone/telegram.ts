import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { errorMessage } from "../errors";
import { withoutControls } from "../printable";
import { hideSecrets } from "../secrets";

/** Telegram takes 4,096 at most. The rest is for what is added to a question later. */
export const MAX_TEXT_CHARS = 3_900;
/** More cannot be downloaded by a bot. */
export const MAX_DOWNLOAD_BYTES = 20_000_000;
const CALL_MS = 30_000;
const DOWNLOAD_MS = 60_000;
/** How long Telegram waits for something new before it answers. */
const WAIT_SECONDS = 50;

const userSchema = z.object({
  id: z.number(),
  first_name: z.string(),
  username: z.string().optional(),
  is_bot: z.boolean().optional(),
});
const messageSchema = z.object({
  from: userSchema.optional(),
  chat: z.object({ id: z.number(), type: z.string() }),
  text: z.string().optional(),
  caption: z.string().optional(),
  /** The same picture in several sizes, the largest last. */
  photo: z.array(z.object({ file_id: z.string() })).optional(),
  document: z
    .object({
      file_id: z.string(),
      file_name: z.string().optional(),
      file_size: z.number().optional(),
    })
    .optional(),
  /** Set if someone else wrote it. */
  forward_origin: z.unknown().optional(),
});
const tapSchema = z.object({
  id: z.string(),
  from: userSchema,
  data: z.string().optional(),
});
const updateSchema = z.object({
  update_id: z.number(),
  message: messageSchema.optional().catch(undefined),
  callback_query: tapSchema.optional().catch(undefined),
});

export type TelegramUser = z.infer<typeof userSchema>;
export type TelegramMessage = z.infer<typeof messageSchema>;
export type Tap = z.infer<typeof tapSchema>;
export type Update = z.infer<typeof updateSchema>;
/** Each button has what comes back when it is tapped. */
export type Button = { text: string; data: string };

export type SendOptions = {
  buttons?: Button[];
  /** The phone makes no sound. */
  isSilent?: boolean;
  signal?: AbortSignal;
};

export class TelegramError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "TelegramError";
  }
}

const answerSchema = z.object({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error_code: z.number().optional(),
  description: z.string().optional(),
  parameters: z.object({ retry_after: z.number().optional() }).optional(),
});

/** The API for bots. The address can be another one, as anybody can run a server for it. */
export class Telegram {
  private readonly address: string;
  private offset = 0;

  constructor(
    private readonly token: string,
    address = Bun.env.TELEGRAM_API_URL?.trim() || "https://api.telegram.org",
  ) {
    this.address = address.replace(/\/+$/, "");
  }

  async me(signal?: AbortSignal): Promise<TelegramUser> {
    return userSchema.parse(await this.call("getMe", {}, signal));
  }

  /** What is new. Waits for something, unless `isWaiting` is false. */
  async updates(isWaiting: boolean, signal: AbortSignal): Promise<Update[]> {
    const timeout = isWaiting ? WAIT_SECONDS : 0;
    const found = z.array(z.unknown()).parse(
      await this.call(
        "getUpdates",
        {
          offset: this.offset,
          timeout,
          allowed_updates: ["message", "callback_query"],
        },
        signal,
        CALL_MS + timeout * 1_000,
      ),
    );
    const updates = found.flatMap((each) => {
      const { data } = updateSchema.safeParse(each);
      return data ? [data] : [];
    });
    for (const { update_id } of updates)
      this.offset = Math.max(this.offset, update_id + 1);
    return updates;
  }

  /** Takes everything that came until now. */
  async waiting(signal: AbortSignal): Promise<Update[]> {
    const all: Update[] = [];
    for (;;) {
      const updates = await this.updates(false, signal);
      if (updates.length === 0) return all;
      all.push(...updates);
    }
  }

  /** Returns the id of the message. */
  async send(
    chat: number,
    text: string,
    { buttons = [], isSilent = false, signal }: SendOptions = {},
  ): Promise<number> {
    const sent = await this.call(
      "sendMessage",
      {
        chat_id: chat,
        text,
        // Telegram would open the address, which tells its owner what is in it.
        link_preview_options: { is_disabled: true },
        disable_notification: isSilent,
        ...(buttons.length > 0 && {
          reply_markup: {
            inline_keyboard: buttons.map(({ text, data }) => [
              { text, callback_data: data },
            ]),
          },
        }),
      },
      signal,
    );
    return z.object({ message_id: z.number() }).parse(sent).message_id;
  }

  /** Replaces a message; its buttons are gone then. */
  async replace(chat: number, message: number, text: string): Promise<void> {
    await this.call("editMessageText", {
      chat_id: chat,
      message_id: message,
      text,
      link_preview_options: { is_disabled: true },
    });
  }

  /** The button stops looking busy. */
  async tapSeen(id: string, text?: string): Promise<void> {
    await this.call("answerCallbackQuery", { callback_query_id: id, text });
  }

  async showTyping(chat: number): Promise<void> {
    await this.call("sendChatAction", { chat_id: chat, action: "typing" });
  }

  async setCommands(
    chat: number,
    commands: { command: string; description: string }[],
  ): Promise<void> {
    await this.call("setMyCommands", {
      commands,
      scope: { type: "chat", chat_id: chat },
    });
  }

  async download(file: string): Promise<Buffer> {
    const { file_path } = z
      .object({ file_path: z.string() })
      .parse(await this.call("getFile", { file_id: file }));
    const response = await this.fetch(
      `/file/bot${this.token}/${file_path}`,
      {},
      AbortSignal.timeout(DOWNLOAD_MS),
    );
    if (!response.ok)
      throw new Error(`Telegram did not give the file (${response.status}).`);
    return Buffer.from(await response.arrayBuffer());
  }

  private async call(
    method: string,
    fields: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs = CALL_MS,
  ): Promise<unknown> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await this.fetch(
      `/bot${this.token}/${method}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(fields),
      },
      signal ? AbortSignal.any([signal, timeout]) : timeout,
    );
    const { data } = answerSchema.safeParse(
      await response.json().catch(() => undefined),
    );
    if (data?.ok) return data.result;
    throw new TelegramError(
      data?.error_code ?? response.status,
      `Telegram: ${this.withoutToken(data?.description ?? `error ${response.status}`)}`,
      data?.parameters?.retry_after,
    );
  }

  private async fetch(
    path: string,
    options: RequestInit,
    signal: AbortSignal,
  ): Promise<Response> {
    try {
      return await fetch(this.address + path, {
        ...options,
        signal,
        // The address contains the token.
        redirect: "error",
      });
    } catch (error) {
      throw new Error(
        `Telegram cannot be reached: ${this.withoutToken(errorMessage(error))}`,
      );
    }
  }

  private withoutToken = (text: string): string =>
    text.replaceAll(this.token, "[token]");
}

/** Splits between lines if it can. Nothing is left out. */
export function splitText(text: string, maxChars = MAX_TEXT_CHARS): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > maxChars) {
    const line = rest.lastIndexOf("\n", maxChars - 1) + 1;
    let end = line > maxChars / 2 ? line : maxChars;
    // Not in the middle of a character.
    if (/[\uD800-\uDBFF]/.test(rest[end - 1])) end--;
    parts.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  return [...parts, rest];
}

/** What can be sent of a text: Telegram can read it, so secrets are hidden. */
export function textsFor(text: string): string[] {
  const shown = hideSecrets(
    withoutControls(stripVTControlCharacters(text)),
  ).trim();
  // It takes no message without visible text.
  return shown ? splitText(shown).filter((part) => part.trim()) : [];
}
