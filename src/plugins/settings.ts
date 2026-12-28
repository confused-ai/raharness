import { readFile, realpath } from "node:fs/promises";
import { z } from "zod";
import { errorCode, errorMessage } from "../errors";
import { fillIn } from "../mcp/settings";
import { writeAtomically } from "../tools/write-atomically";
import { PLUGIN_API_VERSION } from "./api";

export const PLUGIN_NAME = /^[a-z0-9][a-z0-9-]{0,23}$/;

const pluginSchema = z.strictObject({
  enabled: z.boolean().default(true),
  required: z.boolean().default(false),
  allow: z.string().array().default([]),
  config: z.record(z.string(), z.unknown()).default({}),
});

const settingsSchema = z.strictObject({
  plugins: z
    .record(z.string(), pluginSchema)
    .refine(
      (plugins) => Object.keys(plugins).every((name) => PLUGIN_NAME.test(name)),
      "a plugin's name can have up to 24 of a-z, 0-9 and -",
    ),
});

/**
 * What the user decided about a plugin. `required`: do not start without it.
 * `allow` names its tools that may run without asking the user.
 */
export type PluginSettings = z.output<typeof pluginSchema>;

const manifestSchema = z.strictObject({
  apiVersion: z.literal(
    PLUGIN_API_VERSION,
    `must be ${PLUGIN_API_VERSION}, the version that this harness supports`,
  ),
  version: z.string().min(1),
  description: z.string().min(1),
  main: z.string().min(1).optional(),
});

/** What a plugin says about itself, in its plugin.json. */
export type Manifest = z.output<typeof manifestSchema>;

/**
 * Only plugins that are listed here are used. Unlike other settings, a mistake
 * stops the harness: otherwise it could run without a guard that must be there.
 */
export async function readPluginSettings(
  file: string,
): Promise<Record<string, PluginSettings>> {
  try {
    const result = settingsSchema.safeParse(await Bun.file(file).json());
    if (!result.success) throw new Error(z.prettifyError(result.error));
    return result.data.plugins;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return {};
    throw new Error(`Could not read ${file}: ${errorMessage(error)}`);
  }
}

/**
 * Changes what the file says about one plugin, and returns what it said before.
 * Undefined takes the plugin out. Everything else in the file stays.
 */
export async function changePluginSettings(
  file: string,
  name: string,
  change: (before: object | undefined) => object | undefined,
): Promise<object | undefined> {
  // With a mistake in the file, writing it again could lose something.
  await readPluginSettings(file);
  const text = await readFile(file, "utf8").catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return '{"plugins": {}}';
    throw error;
  });
  const settings = JSON.parse(text) as { plugins: Record<string, object> };
  const before = settings.plugins[name];
  const after = change(before);
  if (after) settings.plugins[name] = after;
  else delete settings.plugins[name];
  // A link, as from a folder of dotfiles, should stay one.
  await writeAtomically(
    await realpath(file).catch(() => file),
    `${JSON.stringify(settings, null, 2)}\n`,
    0o600,
  );
  return before;
}

export async function readManifest(file: string): Promise<Manifest> {
  const result = manifestSchema.safeParse(await Bun.file(file).json());
  if (!result.success)
    throw new Error(`plugin.json: ${z.prettifyError(result.error)}`);
  return result.data;
}

/** Replaces ${NAME} in every text, so that keys can stay out of the file. */
export function fillInConfig<T>(
  value: T,
  env: Record<string, string | undefined> = Bun.env,
): T {
  const fill = (part: unknown): unknown => {
    if (typeof part === "string") return fillIn(part, env);
    if (Array.isArray(part)) return part.map(fill);
    if (typeof part === "object" && part !== null)
      return Object.fromEntries(
        Object.entries(part).map(([key, each]) => [key, fill(each)]),
      );
    return part;
  };
  return fill(value) as T;
}
