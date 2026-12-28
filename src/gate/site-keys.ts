import { randomInt } from "node:crypto";
import { z } from "zod";
import { siteKeysFile } from "../paths";
import { readEntries, writeEntries } from "../storage/json-file";

/** The full name of a public website: no address, no port, no wildcard. */
export const SITE =
  /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/;
export const SITE_HINT = "must be the full name of a site, such as example.com";

/** With a `_`, so it can never take the place of PATH or HOME. */
const KEY_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
/** A shorter one could be part of other text, and would be replaced there. */
const MIN_KEY_CHARS = 16;
const MAX_KEY_CHARS = 8_000;

/** A key of the user that commands can use at these sites, without seeing it. */
export type SiteKey = { name: string; value: string; sites: string[] };

const keySchema = z.object({
  value: z
    .string()
    .regex(/^[\x21-\x7e]+$/)
    .min(MIN_KEY_CHARS)
    .max(MAX_KEY_CHARS),
  sites: z.string().regex(SITE).array().min(1),
});

/** Read each time, so that a new key can be used at once. */
export function readSiteKeys(file = siteKeysFile()): SiteKey[] {
  return readEntries(file).flatMap(([name, entry]) => {
    const { data } = keySchema.safeParse(entry);
    return data && KEY_NAME.test(name) ? [{ name, ...data }] : [];
  });
}

/** Those that can be used at one of these sites at least. */
export const keysForSites = (
  sites: string[],
  keys = readSiteKeys(),
): SiteKey[] =>
  keys.filter((key) => key.sites.some((site) => sites.includes(site)));

/** Throws if the name or a site could not work, before anyone types a key. */
export function assertKeyTarget(name: string, sites: string[]): void {
  if (!KEY_NAME.test(name))
    throw new Error(
      `'${name}' cannot be the name of a key. Use capital letters and at least one _, such as GITHUB_TOKEN.`,
    );
  if (sites.length === 0)
    throw new Error(
      `Name the sites that may get ${name}, such as api.github.com.`,
    );
  for (const site of sites)
    if (!SITE.test(site)) throw new Error(`'${site}' ${SITE_HINT}.`);
}

export function saveSiteKey(
  { name, value, sites }: SiteKey,
  file = siteKeysFile(),
): void {
  assertKeyTarget(name, sites);
  if (!keySchema.safeParse({ value, sites }).success)
    throw new Error(
      `A key must have ${MIN_KEY_CHARS} characters at least, and no spaces.`,
    );
  const entries = Object.fromEntries(readEntries(file));
  writeEntries(file, { ...entries, [name]: { sites, value } }, 0o600);
}

/** Returns whether there was one. */
export function removeSiteKey(name: string, file = siteKeysFile()): boolean {
  const entries = Object.fromEntries(readEntries(file));
  if (!Object.hasOwn(entries, name)) return false;
  delete entries[name];
  writeEntries(file, entries, 0o600);
  return true;
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789";

/**
 * What a command gets in place of a key. It has the same length, so an answer in
 * which the two are swapped stays as long as its headers say.
 */
export function standInFor({ value }: SiteKey): string {
  const start = "hidden";
  const rest = Array.from(
    { length: value.length - start.length },
    () => LETTERS[randomInt(LETTERS.length)],
  );
  return `${start}${rest.join("")}`;
}
