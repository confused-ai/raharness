import { readFile, realpath } from "node:fs/promises";
import { z } from "zod";
import { checkedUrl } from "../config";
import { errorCode, errorMessage } from "../errors";
import { writeAtomically } from "../tools/write-atomically";

const allow = z.string().array().default([]);
const reuse = z.record(z.string(), z.int().min(1).max(1_440)).default({});

/** For services that do not let programs register by themselves, such as Slack. */
const oauth = z
  .strictObject({
    clientId: z.string().min(1).optional(),
    clientSecret: z.string().min(1).optional(),
    /** Who may receive the secret. */
    issuer: z.string().optional(),
    scope: z.string().optional(),
    /** Where the browser comes back to: http://localhost:<port>/callback */
    callbackPort: z.int().min(1_024).max(65_535).optional(),
  })
  .refine(
    ({ clientId, clientSecret, issuer }) =>
      !clientSecret || (clientId && issuer),
    "a clientSecret needs the clientId and the issuer it belongs to",
  );

const serverSchema = z.union(
  [
    z.strictObject({
      type: z.literal("stdio").optional(),
      command: z.string().min(1),
      args: z.string().array().default([]),
      env: z.record(z.string(), z.string()).default({}),
      allow,
      reuse,
    }),
    z.strictObject({
      type: z.enum(["http", "sse"]).default("http"),
      url: z.string(),
      headers: z.record(z.string(), z.string()).default({}),
      oauth: oauth.optional(),
      allow,
      reuse,
    }),
  ],
  "give either a command (args, env) or a url (headers, oauth), and optionally allow and reuse (minutes, 1 to 1440)",
);

const SERVER_NAME = /^[A-Za-z0-9-]{1,24}$/;

const settingsSchema = z.object({
  mcpServers: z
    .record(z.string(), serverSchema)
    .refine(
      (servers) => Object.keys(servers).every((name) => SERVER_NAME.test(name)),
      "a server's name can have up to 24 letters, digits or -",
    ),
});

/**
 * `allow` names the tools of a server that may run without asking the user.
 * `reuse` says for how many minutes a result takes the place of the same call.
 */
export type McpServer = z.output<typeof serverSchema>;
export type RemoteServer = Extract<McpServer, { url: string }>;

type Environment = Record<string, string | undefined>;

/** Replaces ${NAME}, so that keys can stay out of the settings file. */
export function fillIn(value: string, env: Environment): string {
  return value.replace(/\$\{(\w+)\}/g, (_, name: string) => {
    const filled = env[name];
    if (!filled) throw new Error(`${name} is not set in the environment.`);
    return filled;
  });
}

function fillInAll(
  values: Record<string, string>,
  env: Environment,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, fillIn(value, env)]),
  );
}

const textsOf = (values: object): Record<string, string> =>
  Object.fromEntries(
    Object.entries(values).filter(([, value]) => typeof value === "string"),
  );

export function parseMcpSettings(text: string): Record<string, McpServer> {
  const result = settingsSchema.safeParse(JSON.parse(text));
  if (!result.success) throw new Error(z.prettifyError(result.error));
  return result.data.mcpServers;
}

/**
 * Returns the settings with everything filled in and checked, ready to connect.
 * ${PWD} is the workspace, for servers that work on its files.
 */
export function resolveServer(
  server: McpServer,
  env: Environment = { ...Bun.env, PWD: process.cwd() },
): McpServer {
  return "command" in server
    ? {
        ...server,
        args: server.args.map((arg) => fillIn(arg, env)),
        env: fillInAll(server.env, env),
      }
    : {
        ...server,
        url: checkedUrl("url", server.url),
        headers: fillInAll(server.headers, env),
        ...(server.oauth && {
          oauth: {
            ...server.oauth,
            ...fillInAll(textsOf(server.oauth), env),
          },
        }),
      };
}

/** Adds a server, or takes one out. What else is in the file stays. */
export async function changeMcpSettings(
  file: string,
  name: string,
  server: { url: string } | undefined,
): Promise<void> {
  const text = await readFile(file, "utf8").catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return '{"mcpServers": {}}';
    throw error;
  });
  parseMcpSettings(text);
  const settings = JSON.parse(text) as { mcpServers: Record<string, unknown> };
  if (server) settings.mcpServers[name] = server;
  else delete settings.mcpServers[name];
  const changed = `${JSON.stringify(settings, null, 2)}\n`;
  parseMcpSettings(changed);
  // A link, as from a folder of dotfiles, should stay one.
  await writeAtomically(await realpath(file).catch(() => file), changed, 0o600);
}

/** Without the file there are no servers. */
export async function readMcpSettings(
  file: string,
): Promise<Record<string, McpServer>> {
  try {
    return parseMcpSettings(await Bun.file(file).text());
  } catch (error) {
    if (errorCode(error) === "ENOENT") return {};
    throw new Error(`Could not read ${file}: ${errorMessage(error)}`);
  }
}
