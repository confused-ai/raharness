import { readSettings, saveSettings } from "../env-file";
import {
  assertKeyTarget,
  readSiteKeys,
  removeSiteKey,
  saveSiteKey,
  type SiteKey,
} from "../gate/site-keys";
import { COMMAND, environmentFile } from "../installed";
import { readVariable, type Environment } from "../settings";
import { findTarget, isInUse, KEY_OWNERS, masked } from "./key-targets";
import { terminalQuestions, type Questions } from "./questions";

/** The keys that are set, without showing them, and where they come from. */
export function describeKeys(
  env: Environment,
  saved: Record<string, string>,
  file: string,
  siteKeys: SiteKey[] = [],
): string {
  const rows = KEY_OWNERS.flatMap((target) => {
    const key = target.keyName && readVariable(env, target.keyName);
    if (!key) return [];
    const from =
      saved[target.keyName!] === env[target.keyName!] ? file : "your shell";
    const use = isInUse(target, env) ? "  (in use)" : "";
    return [`${target.id.padEnd(18)}${masked(key).padEnd(10)}${from}${use}`];
  });
  const hint = `Add or change one: ${COMMAND} setup\nDelete one: ${COMMAND} keys remove <provider>`;
  return [
    rows.length > 0 ? rows.join("\n") : "No keys are set.",
    hint,
    describeSiteKeys(siteKeys),
  ].join("\n\n");
}

function describeSiteKeys(keys: SiteKey[]): string {
  const rows = keys.map(
    ({ name, value, sites }) =>
      `${name.padEnd(18)} ${masked(value).padEnd(10)}only for ${sites.join(", ")}`,
  );
  return [
    "Keys that commands can use at certain sites, without seeing them:",
    ...(rows.length > 0 ? rows : ["None."]),
    `Add or change one: ${COMMAND} keys add GITHUB_TOKEN api.github.com\nDelete one: ${COMMAND} keys remove <name>`,
  ].join("\n");
}

/** Asks for a key that commands can use at these sites. It is never shown. */
export async function addSiteKey(
  [name = "", ...sites]: string[],
  { say, ask }: Pick<Questions, "say" | "ask">,
  file?: string,
): Promise<void> {
  const wanted = [...new Set(sites.map((site) => site.toLowerCase()))];
  assertKeyTarget(name, wanted);
  const value = await ask(`Value of ${name} (not shown): `, { hidden: true });
  saveSiteKey({ name, value: value.trim(), sites: wanted }, file);
  say(
    `\nSaved. A command can use it at ${wanted.join(", ")} if you approve that command, and sees only a stand-in for it. The agent learns about it at the next start.\n`,
  );
}

/** Deletes a key from the settings file. */
export async function removeKey(
  id: string,
  env: Environment,
  file: string,
): Promise<string> {
  const target = findTarget(id.toLowerCase(), KEY_OWNERS);
  const { keyName } = target;
  if (!keyName) return `${target.label}: there is no key to delete.`;
  const saved = (await readSettings(file))[keyName];
  if (saved === undefined)
    return readVariable(env, keyName)
      ? `${keyName} is set in your shell, not in ${file}. Unset it there.`
      : `There is no key for ${target.id}.`;
  await saveSettings(file, { [keyName]: undefined });
  const lines = [
    `Deleted ${keyName} from ${file}. It stays valid until you revoke it at the provider.`,
  ];
  if (isInUse(target, env) && !target.keyOptional)
    lines.push(
      `Your model needs it. Choose another one with \`${COMMAND} setup\`.`,
    );
  return lines.join("\n");
}

/** `raharness keys [add <name> <site…> | remove <provider or name>]` */
export async function runKeys(args: string[]): Promise<void> {
  const file = environmentFile();
  const [action, provider, ...rest] = args;
  if (action === undefined) return console.log(await listKeys(file));
  if (action === "add") {
    if (!process.stdin.isTTY || !process.stdout.isTTY)
      throw new Error("Run this in a terminal: it asks for the key.");
    using questions = terminalQuestions();
    return await addSiteKey(args.slice(1), questions);
  }
  if (action !== "remove" || !provider || rest.length > 0)
    throw new Error(
      `Use \`${COMMAND} keys\`, \`${COMMAND} keys add <name> <site>\` or \`${COMMAND} keys remove <provider or name>\`.`,
    );
  if (removeSiteKey(provider))
    return console.log(
      `Deleted ${provider}. It stays valid until you revoke it at the site.`,
    );
  console.log(await removeKey(provider, Bun.env, file));
}

const listKeys = async (file: string): Promise<string> =>
  describeKeys(Bun.env, await readSettings(file), file, readSiteKeys());

/** /keys only lists. Whatever is typed after it is not sent to the model either. */
export async function keysCommand(input: string): Promise<string | undefined> {
  const [command, ...rest] = input.split(/\s+/);
  if (command.toLowerCase() !== "/keys") return undefined;
  const file = environmentFile();
  const list = await listKeys(file);
  const refusal =
    "Keys cannot be changed in a conversation. Use the commands below in your shell, then start the harness again.\n\n";
  return rest.length > 0 ? refusal + list : list;
}
