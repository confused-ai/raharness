import { randomBytes } from "node:crypto";
import { harnessNote } from "../agent/harness-note";
import { COMMAND } from "../installed";
import { readPhone, removePhone, savePhone, type Phone } from "../phone/phone";
import { Telegram } from "../phone/telegram";
import { printable } from "../printable";
import { runCli } from "./app";
import { PhoneView } from "./phone-view";
import { terminalQuestions, type Questions } from "./questions";

const NOTE = harnessNote(
  "The user writes from their phone, in a chat that shows plain text only. Keep answers short, without tables, headings or other Markdown. They cannot open files on this computer, so put what they need into your answer.",
);

const ABOUT_BOTS = `Raharness uses a Telegram bot of your own. To make one:

  1. In Telegram, open a chat with @BotFather and send /newbot
  2. Choose any name. It gives you a token

Good to know: Telegram can read what you and the bot write, as chats with bots
are not end-to-end encrypted. Who can use your Telegram account can use this, too.
`;

/** Finds out which account is the user's: only they see the code. */
export async function connectPhone(
  { say, ask, signal }: Questions,
  telegramFor = (token: string) => new Telegram(token),
): Promise<Phone> {
  say(ABOUT_BOTS);
  const token = await ask("Token: ", { hidden: true });
  if (!/^\d+:[\w-]{20,}$/.test(token))
    throw new Error("That is not a token. It looks like 123456789:AAE…");
  const telegram = telegramFor(token);
  const bot = (await telegram.me(signal)).username ?? "";
  const code = randomBytes(9).toString("base64url");
  say(
    `\nNow open this on your phone and tap Start:\n\n  https://t.me/${printable(bot)}?start=${code}\n\nOr send this to @${printable(bot)}:  /start ${code}\n`,
  );
  for (;;) {
    for (const { message } of await telegram.updates(true, signal)) {
      const { from, chat, text } = message ?? {};
      if (!from || from.is_bot || chat?.type !== "private") continue;
      if (text?.trim() !== `/start ${code}`) continue;
      const name = printable(
        from.username
          ? `${from.first_name} (@${from.username})`
          : from.first_name,
      );
      const answer = await ask(`${name} is there. Is that you? [y/N] `);
      if (!/^y(es)?$/i.test(answer)) throw new Error("Nothing was saved.");
      return { token, bot, user: from.id, name };
    }
  }
}

async function connect(): Promise<Phone> {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error(
      `No phone is connected yet. Run \`${COMMAND} phone\` in a terminal: it asks some questions.`,
    );
  using questions = terminalQuestions();
  const phone = await connectPhone(questions);
  savePhone(phone);
  questions.say(
    `\nSaved. From now on, the answers of scheduled tasks are sent there as well. \`${COMMAND} phone remove\` ends that.\n`,
  );
  return phone;
}

/** `raharness phone [remove]` */
export async function runPhone(
  args: string[],
  setUpFirst: () => Promise<void>,
): Promise<void> {
  if (args.length === 1 && args[0] === "remove") {
    const phone = readPhone();
    removePhone();
    return console.log(
      phone
        ? `Disconnected. To make the token useless as well, send /revoke to @BotFather and choose @${phone.bot}.`
        : "No phone is connected.",
    );
  }
  if (args.length > 0)
    throw new Error(`Use \`${COMMAND} phone\` or \`${COMMAND} phone remove\`.`);
  await setUpFirst();
  const phone = readPhone() ?? (await connect());
  await runCli({
    hasUser: true,
    note: NOTE,
    createView: (controls) =>
      new PhoneView(new Telegram(phone.token), phone, controls),
  });
}
