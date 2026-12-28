import { rmSync } from "node:fs";
import { z } from "zod";
import { errorMessage } from "../errors";
import { phoneFile } from "../paths";
import { readEntries, writeEntries } from "../storage/json-file";
import { Telegram, textsFor } from "./telegram";

const phoneSchema = z.object({
  token: z.string().min(1),
  /** The name of the bot. */
  bot: z.string(),
  /** The only account that is listened to. A private chat has the same id. */
  user: z.number(),
  name: z.string(),
});

export type Phone = z.infer<typeof phoneSchema>;

export const readPhone = (file = phoneFile()): Phone | undefined =>
  phoneSchema.safeParse(Object.fromEntries(readEntries(file))).data;

export const savePhone = (phone: Phone, file = phoneFile()): void =>
  writeEntries(file, phone, 0o600);

export const removePhone = (file = phoneFile()): void =>
  rmSync(file, { force: true });

/** Sends something to the user's phone, if there is one. Never throws. */
export async function tellPhone(text: string): Promise<void> {
  const phone = readPhone();
  if (!phone) return;
  const telegram = new Telegram(phone.token);
  try {
    for (const part of textsFor(text)) await telegram.send(phone.user, part);
  } catch (error) {
    console.error(`Not sent to your phone: ${errorMessage(error)}`);
  }
}
