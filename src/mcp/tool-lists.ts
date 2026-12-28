import { z } from "zod";
import { errorMessage } from "../errors";
import { logEvent } from "../logger";
import { readEntries, writeEntries } from "../storage/json-file";
import type { McpServer } from "./settings";
import type { McpToolInfo } from "./tools";

/** After this, a server is asked again for its tools when the harness starts. */
const MAX_AGE_MS = 24 * 60 * 60_000;

const listSchema = z.object({
  at: z.number(),
  tools: z.array(
    z.looseObject({
      name: z.string(),
      description: z.string().optional(),
      inputSchema: z.looseObject({ type: z.literal("object") }),
    }),
  ),
});

/** Other settings, or another folder that it works on, can mean other tools. */
function keyOf(name: string, settings: McpServer): string {
  const text = JSON.stringify([name, settings]);
  const folder = text.includes("${PWD}") ? process.cwd() : "";
  const hash = new Bun.CryptoHasher("sha256").update(text + folder);
  return `${name}:${hash.digest("hex").slice(0, 32)}`;
}

const isRecent = (at: number): boolean =>
  at <= Date.now() && Date.now() - at < MAX_AGE_MS;

/** Which tools each server has, so that it need not start before one is used. */
export class ToolLists {
  constructor(private readonly file: string) {}

  get(name: string, settings: McpServer): McpToolInfo[] | undefined {
    const key = keyOf(name, settings);
    const entry = readEntries(this.file).find(([each]) => each === key);
    const { data } = listSchema.safeParse(entry?.[1]);
    return data && isRecent(data.at)
      ? (data.tools as McpToolInfo[])
      : undefined;
  }

  set(name: string, settings: McpServer, tools: McpToolInfo[]): void {
    const others = readEntries(this.file).filter(([, entry]) =>
      isRecent(listSchema.safeParse(entry).data?.at ?? 0),
    );
    this.write({
      ...Object.fromEntries(others),
      [keyOf(name, settings)]: { at: Date.now(), tools },
    });
  }

  forget(name: string, settings: McpServer): void {
    const key = keyOf(name, settings);
    this.write(
      Object.fromEntries(
        readEntries(this.file).filter(([each]) => each !== key),
      ),
    );
  }

  /** All servers are asked again at the next start. */
  clear(): void {
    this.write({});
  }

  /** Without the file, starting takes longer. That is no reason to fail. */
  private write(entries: Record<string, unknown>): void {
    try {
      writeEntries(this.file, entries);
    } catch (error) {
      logEvent("warn", "mcp.list_not_saved", "mcp", {
        error: errorMessage(error),
      });
    }
  }
}
