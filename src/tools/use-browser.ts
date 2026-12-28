import { structuredPatch } from "diff";
import { z } from "zod";
import type { Browser, Described, PageText } from "../browser/browser";
import { isLocal } from "../browser/gate";
import { parseKey, type Key } from "../browser/keys";
import { EVERY_GATE_PORT } from "../gate/ports";
import { oneLine } from "../one-line";
import { printable } from "../printable";
import { containsSecret } from "../secrets";
import { MAX_TOOL_OUTPUT_CHARS, dropCutCharacter } from "./output";
import { assertPublicHttps } from "./public-address";
import { defineTool, flag, positiveInteger, text, type Tool } from "./tool";

const MAX_LABEL_CHARS = 100;
const MAX_URL_CHARS = 300;
/** Room for the title, the address and the note at the end. */
const FRAME_CHARS = 600;
const MAX_ASKED = 10;
const MAX_ASKED_CHARS = 200;
/** A shorter page is clearer as a whole than as what changed on it. */
const MIN_CHARS_FOR_CHANGES = 2000;
const DIFF_TIMEOUT_MS = 300;

const ACTIONS = [
  "open",
  "read",
  "click",
  "type",
  "press",
  "hover",
  "scroll",
  "back",
  "look",
] as const;

/** After these, the agent already knows most of the page. */
const STEPS = new Set<string>(["click", "type", "press", "hover", "scroll"]);

type Input = {
  action: (typeof ACTIONS)[number];
  url?: string;
  site?: string;
  element?: number;
  text?: string;
  enter?: boolean;
  key?: string;
  numbers?: boolean;
  from?: number;
};

const needs = (action: string, name: string): Error =>
  new Error(`The action "${action}" needs '${name}'.`);

function checkedAddress(url: string | undefined): URL {
  if (!url) throw needs("open", "url");
  const address = URL.parse(url);
  if (!address) throw new Error("Tool input 'url' must be a valid URL.");
  if (!isLocal(address)) assertPublicHttps(address);
  else if (EVERY_GATE_PORT.includes(Number(address.port)))
    throw new Error("This port belongs to the browser itself.");
  return address;
}

/** What an element is, in words that a page cannot use to pose as the harness. */
function nameOf({ kind, label, icon, where }: Described): string {
  const quoted = (text: string): string =>
    JSON.stringify(printable(text, MAX_LABEL_CHARS));
  return [
    `the ${printable(kind)} ${label ? quoted(label) : "without a name"}`,
    ...(icon ? [`icon ${quoted(icon)}`] : []),
    ...(where ? [`in ${quoted(where)}`] : []),
  ].join(", ");
}

function checkSite(browser: Browser, site: string | undefined): void {
  if (site !== browser.site)
    throw new Error(
      `The page that is open is on ${browser.site}. Set 'site' to that if you mean this page.`,
    );
}

/** Checks a click or a text against the page as it is now. */
async function checkedElement(
  browser: Browser,
  { action, site, element, text: typed }: Input,
): Promise<{ number: number; name: string }> {
  if (element === undefined) throw needs(action, "element");
  if (action === "type" && typed === undefined) throw needs(action, "text");
  const found = await browser.describe(element);
  checkSite(browser, site);
  const name = nameOf(found);
  if (found.isDisabled) throw new Error(`${name} is disabled now.`);
  if (action === "type") {
    if (!found.canType)
      throw new Error(`Nothing can be typed into ${name}. Click it instead.`);
    if (found.isPrivate)
      throw new Error(
        `${name} is for a password, a code or a payment. Only the user may fill in such a field, in their own browser. Tell them so.`,
      );
    if (containsSecret(typed ?? ""))
      throw new Error("The text looks like it has a key or a password in it.");
  }
  return { number: element, name };
}

/** Checks a key against what it goes to on the page as it is now. */
async function checkedKey(
  browser: Browser,
  { site, key: written }: Input,
): Promise<{ key: Key; name: string }> {
  if (!written) throw needs("press", "key");
  const key = parseKey(written);
  const target = await browser.focused();
  checkSite(browser, site);
  const name = target ? nameOf(target) : "the page";
  // One by one, nobody would notice a password.
  if (key.isCharacter && target?.canType)
    throw new Error(`To write into ${name}, use action "type".`);
  return { key, name };
}

/** The lines that a step changed, or undefined if the whole page is clearer. */
function changesOf(before: string, after: string): string | undefined {
  if (before === after) return "(The text of the page is the same as before.)";
  if (after.length < MIN_CHARS_FOR_CHANGES) return undefined;
  const patch = structuredPatch("", "", before, after, "", "", {
    context: 1,
    timeout: DIFF_TIMEOUT_MS,
  });
  const changes = patch?.hunks
    .map(({ lines }) =>
      lines.filter((line) => !line.startsWith("\\")).join("\n"),
    )
    .join("\n…\n");
  if (!changes || changes.length > after.length / 2) return undefined;
  return `[Only what changed: + is new, - is gone. The rest is as before. For the whole page, use action "read".]\n${changes}`;
}

/** What the page asked, and what went wrong on it. */
function notesOf({ asked, problems }: PageText): string[] {
  const lines = asked
    .slice(0, MAX_ASKED)
    .map((line) => oneLine(line, MAX_ASKED_CHARS));
  if (problems.length > 0)
    lines.push("Problems on the page:", ...problems.map((line) => `- ${line}`));
  return lines.length > 0 ? [`${lines.join("\n")}\n`] : [];
}

/** The page as text, or the part that begins at `from`, or what is new on it. */
function pageText(
  page: PageText,
  maxChars: number,
  from = 0,
  before?: string,
): string {
  const { title, url, text } = page;
  if (from > 0 && from >= text.length)
    throw new Error(`The page has only ${text.length} characters.`);
  const notes = notesOf(page);
  const room = Math.max(
    maxChars - FRAME_CHARS - notes.join("").length,
    FRAME_CHARS,
  );
  const head = [
    `${oneLine(title, MAX_LABEL_CHARS) || "(no title)"}\n${oneLine(url, MAX_URL_CHARS)}\n`,
    ...notes,
  ];
  const changes = before === undefined ? undefined : changesOf(before, text);
  if (changes !== undefined && changes.length <= room)
    return [...head, changes].join("\n");
  const part = dropCutCharacter(text.slice(from, from + room));
  const end = from + part.length;
  return [
    ...head,
    part || "(no text)",
    ...(end < text.length
      ? [
          `\n[truncated: characters ${from} to ${end} of ${text.length}. For more, use action "read" with from ${end}.]`,
        ]
      : []),
  ].join("\n");
}

/** A real browser, for pages that are empty without their scripts, and forms. */
export function useBrowserTool(browser: Browser): Tool {
  /** What the user was told that a call does. */
  const promised = new WeakMap<object, string>();
  const checkPromise = (call: object | undefined, name: string): void => {
    const said = call && promised.get(call);
    if (said !== undefined && said !== name)
      throw new Error(
        `The page has changed: that element is now ${name}. Read the page again.`,
      );
  };
  /** The page as the agent last got it. */
  let known: string | undefined;
  return defineTool({
    name: "use_browser",
    volatile: true,
    description: `Use a web page in a real browser: when fetch_url shows too little, to click or fill in a form, or to check a web app on localhost. One tab, signed in nowhere. Every action returns the page as text, in which [12 button "Send"] is element 12, or only what changed on it, and also errors in its scripts and failed requests. Make one call at a time. Actions: open (url), read (from), click (site, element), type (site, element, text, enter), press (site, key: goes to what was last clicked), hover (element, for menus), scroll (to the end, for more), back, look (a picture of the page; numbers).`,
    input: z.object({
      action: z
        .enum(ACTIONS, `must be one of: ${ACTIONS.join(", ")}.`)
        .describe("What to do."),
      url: text(
        "For open: a public HTTPS address, or http://localhost with a port.",
      ).optional(),
      site: text(
        "For click, type and press: the host of the open page, such as example.com.",
      ).optional(),
      element: positiveInteger(
        "For click, type and hover: the number of the element.",
      ).optional(),
      text: text(
        "For type: replaces what the field has. For a choice: one of its options.",
      ).optional(),
      enter: flag("For type: press Enter afterwards.").optional(),
      key: text(
        "For press: a key such as Escape, Tab, ArrowDown, / or Control+K.",
      ).optional(),
      numbers: flag(
        "For look: write the number of each element on the picture.",
      ).optional(),
      from: positiveInteger(
        "For read: the character to begin at in a long page.",
      ).optional(),
    }),
    approvalReason: async (input, { call }) => {
      switch (input.action) {
        case "open": {
          const address = checkedAddress(input.url);
          return isLocal(address)
            ? "Opens a program that runs on this computer, in a browser without your accounts."
            : "Opens this address in a browser without your accounts. Check that it contains no private data.";
        }
        case "click":
        case "type": {
          const { name } = await checkedElement(browser, input);
          promised.set(call, name);
          return input.action === "click"
            ? `Clicks ${name} on ${input.site}.`
            : `Types this into ${name} on ${input.site}${input.enter ? " and presses Enter" : ""}. The site can see it.`;
        }
        case "press": {
          const { key, name } = await checkedKey(browser, input);
          promised.set(call, name);
          return `Presses ${key.name} in ${name} on ${input.site}.`;
        }
        default:
          // Stays on a page that the user let it open.
          return undefined;
      }
    },
    run: async (input, context) => {
      const { timeoutMs, maxOutputChars = MAX_TOOL_OUTPUT_CHARS } = context;
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = context.signal
        ? AbortSignal.any([context.signal, timeout])
        : timeout;
      const act = async (): Promise<string> => {
        switch (input.action) {
          case "open":
            await browser.open(checkedAddress(input.url).href, signal);
            break;
          case "click":
          case "type": {
            const { number, name } = await checkedElement(browser, input);
            checkPromise(context.call, name);
            if (input.action === "click") await browser.click(number, signal);
            else
              await browser.type(
                number,
                input.text ?? "",
                input.enter ?? false,
                signal,
              );
            break;
          }
          case "press": {
            const { key, name } = await checkedKey(browser, input);
            checkPromise(context.call, name);
            await browser.press(key, signal);
            break;
          }
          case "hover":
            if (input.element === undefined) throw needs("hover", "element");
            await browser.hover(input.element, signal);
            break;
          case "scroll":
            await browser.scroll(signal);
            break;
          case "back":
            await browser.back(signal);
            break;
          case "look": {
            if (!context.attach)
              throw new Error("Images cannot be shown here.");
            context.attach({
              label: `[Image: ${browser.site}]`,
              mediaType: "image/jpeg",
              data: await browser.picture(signal, input.numbers),
            });
            return "A picture of the page comes after the results.";
          }
          case "read":
            break;
        }
        const page = await browser.read(signal);
        const before = STEPS.has(input.action) ? known : undefined;
        const text = pageText(
          page,
          maxOutputChars,
          input.action === "read" ? input.from : 0,
          before,
        );
        known = page.text;
        return text;
      };
      try {
        return await act();
      } catch (error) {
        if (context.signal?.aborted)
          throw new Error("The browser was stopped by the user.");
        if (timeout.aborted)
          throw new Error(
            `The page took longer than ${timeoutMs} ms. Use action "read" to see what is there.`,
          );
        throw error;
      }
    },
  });
}
