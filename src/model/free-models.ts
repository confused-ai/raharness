import { z } from "zod";
import { KeyRefused } from "./model-list";

const TIMEOUT_MS = 15_000;
const ADDRESS = "https://freellmrouter.com/api/v1";

/** OpenRouter itself picks a free model here that can do what a request needs. */
const ANY_FREE_MODEL = "openrouter/free";

const isFree = (model: string): boolean =>
  model === ANY_FREE_MODEL || model.endsWith(":free");

/**
 * Those of OpenRouter's models that cost nothing, the best first. Only OpenRouter
 * decides what is free: `ranked` comes from elsewhere, and must not add a paid one.
 */
export function freeModels(models: string[], ranked: string[] = []): string[] {
  const free = models.filter(isFree);
  if (free.length === 0) return [ANY_FREE_MODEL];
  const known = [...ranked, ANY_FREE_MODEL].filter((id) => free.includes(id));
  return [...new Set([...known, ...free])];
}

/** The free models that can use tools, those with the fewest reported problems first. */
export async function rankedFreeModels(connection: {
  apiKey: string;
  baseUrl?: string;
  signal: AbortSignal;
}): Promise<string[]> {
  const { apiKey, baseUrl = ADDRESS, signal } = connection;
  const response = await fetch(
    `${baseUrl}/models/ids?useCase=tools&sort=leastIssues&timeRange=24h`,
    {
      headers: { authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
      // The key must not follow to another address.
      redirect: "error",
    },
  );
  if (response.status === 401)
    throw new KeyRefused("freellmrouter.com does not accept this key.");
  if (!response.ok)
    throw new Error(`freellmrouter.com answered with ${response.status}.`);
  return z.object({ ids: z.array(z.string()) }).parse(await response.json())
    .ids;
}
