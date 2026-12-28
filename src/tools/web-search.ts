import { z } from "zod";
import { containsSecret } from "../secrets";
import { limitOutput } from "./output";
import { defineTool, type Tool } from "./tool";

const REUSE_MS = 60 * 60_000;
const DEFAULT_RESULTS = 8;
const MAX_RESULTS = 20;
/** The limits of Brave, which are the stricter ones. */
const MAX_QUERY_CHARS = 600;
const MAX_QUERY_WORDS = 75;

const PERIODS = ["day", "week", "month", "year"] as const;

type Search = {
  query: string;
  count: number;
  period?: (typeof PERIODS)[number];
};
type Found = { title: string; url: string; text: string; date?: string };

export type SearchProvider = {
  name: string;
  /** The setting that holds the key. */
  keyName: string;
  url: string;
  request: (search: Search, key: string) => { url?: string; init: RequestInit };
  results: (body: unknown) => Found[];
};

const text = z.string().nullish();

const tavilyResults = z.object({
  results: z.array(
    z.object({
      title: text,
      url: z.string(),
      content: text,
      published_date: text,
    }),
  ),
});

const braveResults = z.object({
  // Left out when nothing was found.
  web: z
    .object({
      results: z.array(
        z.object({
          title: text,
          url: z.string(),
          description: text,
          page_age: text,
        }),
      ),
    })
    .nullish(),
});

const BRAVE_PERIODS = { day: "pd", week: "pw", month: "pm", year: "py" };

/** The first one with a key is used. */
export const SEARCH_PROVIDERS: SearchProvider[] = [
  {
    name: "Tavily",
    keyName: "TAVILY_API_KEY",
    url: "https://api.tavily.com/search",
    request: ({ query, count, period }, key) => ({
      init: {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          query,
          max_results: count,
          include_published_date: true,
          ...(period && { time_range: period }),
        }),
      },
    }),
    results: (body) =>
      tavilyResults.parse(body).results.map((found) => ({
        title: found.title ?? "",
        url: found.url,
        text: found.content ?? "",
        date: found.published_date ?? undefined,
      })),
  },
  {
    name: "Brave Search",
    keyName: "BRAVE_API_KEY",
    url: "https://api.search.brave.com/res/v1/web/search",
    request: ({ query, count, period }, key) => ({
      url: `?${new URLSearchParams({
        q: query,
        count: String(count),
        // Marks the words that were found with HTML otherwise.
        text_decorations: "false",
        ...(period && { freshness: BRAVE_PERIODS[period] }),
      })}`,
      init: {
        headers: { "x-subscription-token": key, accept: "application/json" },
      },
    }),
    results: (body) =>
      (braveResults.parse(body).web?.results ?? []).map((found) => ({
        title: found.title ?? "",
        url: found.url,
        text: found.description ?? "",
        date: found.page_age ?? undefined,
      })),
  },
];

const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();

function shown({ title, url, text: summary, date }: Found, at: number): string {
  const day = date ? new Date(date) : undefined;
  const when =
    day && !Number.isNaN(day.getTime())
      ? ` (${day.toISOString().slice(0, 10)})`
      : "";
  return [`${at + 1}. ${oneLine(title) || url}${when}`, url, oneLine(summary)]
    .filter(Boolean)
    .join("\n   ");
}

/** What the user can do about it, which the model cannot. */
function failure({ name, keyName }: SearchProvider, status: number): string {
  // Brave answers 422 to a wrong key, and also to a request that it rejects.
  if (status === 401 || status === 403 || status === 422)
    return `${name} did not accept the search (HTTP ${status}). The user should check ${keyName}.`;
  if (status === 429 || status === 432 || status === 433)
    return `${name} allows no more searches now (HTTP ${status}). Go on without searching, or try again later.`;
  return `${name} failed with HTTP ${status}.`;
}

/** Undefined without a key, so that no agent plans with a tool that cannot work. */
export function webSearchTool(
  env: Record<string, string | undefined>,
  providers = SEARCH_PROVIDERS,
): Tool | undefined {
  const provider = providers.find(({ keyName }) => env[keyName]?.trim());
  if (!provider) return undefined;
  const key = String(env[provider.keyName]).trim();

  return defineTool({
    name: "web_search",
    readOnly: true,
    volatile: true,
    description:
      "Search the web. Returns titles, addresses and short extracts; open the pages that matter with fetch_url before relying on them. Requires user approval.",
    input: z.object({
      query: z
        .string("must be a text.")
        .trim()
        .min(1, "must not be empty.")
        .max(
          MAX_QUERY_CHARS,
          `must have at most ${MAX_QUERY_CHARS} characters.`,
        )
        .refine(
          (query) => query.split(/\s+/).length <= MAX_QUERY_WORDS,
          `must have at most ${MAX_QUERY_WORDS} words.`,
        )
        .describe("What to search for. It leaves this computer."),
      count: z
        .int("must be a whole number.")
        .min(1, "must be at least 1.")
        .max(MAX_RESULTS, `must be at most ${MAX_RESULTS}.`)
        .default(DEFAULT_RESULTS)
        .describe(`How many results, at most ${MAX_RESULTS}.`),
      period: z
        .enum(PERIODS, `must be one of: ${PERIODS.join(", ")}.`)
        .optional()
        .describe("Only pages from the last day, week, month or year."),
    }),
    approvalReason: ({ query }) => {
      if (containsSecret(query))
        throw new Error("The query contains a secret. Search without it.");
      return `Sends the query to ${provider.name}. Check that it contains no private data.`;
    },
    reuse: ({ query, count, period }) => ({
      intent: `${query.toLowerCase().replace(/\s+/g, " ")} (${count}, ${period ?? "any time"})`,
      scope: "everywhere",
      dependsOn: "time",
      maxAgeMs: REUSE_MS,
    }),
    run: async (search, { timeoutMs, signal, maxOutputChars }) => {
      const timeout = AbortSignal.timeout(timeoutMs);
      const { url = "", init } = provider.request(search, key);
      try {
        const response = await fetch(`${provider.url}${url}`, {
          ...init,
          // The key must not follow to another address.
          redirect: "error",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        if (!response.ok) throw new Error(failure(provider, response.status));
        const found = provider.results(await response.json());
        return found.length > 0
          ? limitOutput(found.map(shown).join("\n\n"), maxOutputChars)
          : "Nothing found.";
      } catch (error) {
        if (signal?.aborted) throw new Error("Search cancelled by user.");
        if (timeout.aborted)
          throw new Error(`The search timed out after ${timeoutMs} ms.`);
        if (error instanceof z.ZodError || error instanceof SyntaxError)
          throw new Error(
            `${provider.name} sent an answer that is not usable.`,
          );
        throw error;
      }
    },
  });
}
