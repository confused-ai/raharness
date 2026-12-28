import { expect, test } from "bun:test";
import { SEARCH_PROVIDERS, webSearchTool } from "../src/tools/web-search";
import type { Tool } from "../src/tools/tool";

const KEY = "test-key-1";

/** The tool, with a server in place of the search service. */
function searchAt(keyName: string, url: string): Tool {
  const tool = webSearchTool(
    { [keyName]: KEY },
    SEARCH_PROVIDERS.map((provider) => ({ ...provider, url })),
  );
  if (!tool) throw new Error("There is no search tool.");
  return tool;
}

const search = (tool: Tool, input: object, signal?: AbortSignal) =>
  tool.run(input, { timeoutMs: 2_000, signal });

test("there is no search tool without a key", () => {
  expect(webSearchTool({})).toBeUndefined();
  expect(webSearchTool({ BRAVE_API_KEY: " " })).toBeUndefined();
  expect(webSearchTool({ BRAVE_API_KEY: "k" })).toBeDefined();
});

test("searches with Tavily", async () => {
  let received: { body: unknown; authorization: string | null } | undefined;
  await using server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      received = {
        body: await request.json(),
        authorization: request.headers.get("authorization"),
      };
      return Response.json({
        results: [
          {
            title: "Bun  1.3",
            url: "https://bun.sh/blog",
            content: "What is\nnew",
            published_date: "Tue, 11 Mar 2025 17:00:00 GMT",
          },
          { title: "", url: "https://b.example", content: "", score: 1 },
        ],
      });
    },
  });
  const tool = searchAt("TAVILY_API_KEY", server.url.href);
  expect(await search(tool, { query: "bun news", period: "week" })).toBe(
    "1. Bun 1.3 (2025-03-11)\n   https://bun.sh/blog\n   What is new\n\n2. https://b.example\n   https://b.example",
  );
  expect(received).toEqual({
    authorization: `Bearer ${KEY}`,
    body: {
      query: "bun news",
      max_results: 8,
      include_published_date: true,
      time_range: "week",
    },
  });
});

test("searches with Brave", async () => {
  let received: { search: URLSearchParams; key: string | null } | undefined;
  await using server = Bun.serve({
    port: 0,
    fetch: (request) => {
      received = {
        search: new URL(request.url).searchParams,
        key: request.headers.get("x-subscription-token"),
      };
      return Response.json(
        received.search.get("q") === "nothing"
          ? { type: "search" }
          : {
              web: {
                results: [
                  {
                    title: "Docs",
                    url: "https://a.example",
                    description: "Text",
                    page_age: "2026-01-02T03:04:05",
                  },
                ],
              },
            },
      );
    },
  });
  const tool = searchAt("BRAVE_API_KEY", server.url.href);
  const input = { query: "a & b", count: 3, period: "month" };
  expect(await search(tool, input)).toMatch(
    /^1\. Docs \(2026-01-0\d\)\n   https:\/\/a\.example\n   Text$/,
  );
  expect(received?.key).toBe(KEY);
  expect(Object.fromEntries(received!.search)).toMatchObject({
    q: "a & b",
    count: "3",
    freshness: "pm",
  });
  expect(await search(tool, { query: "nothing" })).toBe("Nothing found.");
});

test("says what went wrong, and never shows the key", async () => {
  let status = 401;
  await using server = Bun.serve({
    port: 0,
    fetch: () => new Response(`no: ${KEY}`, { status }),
  });
  const tool = searchAt("TAVILY_API_KEY", server.url.href);
  const failure = () =>
    search(tool, { query: "x" }).then(
      () => "",
      (error: Error) => error.message,
    );
  expect(await failure()).toBe(
    "Tavily did not accept the search (HTTP 401). The user should check TAVILY_API_KEY.",
  );
  status = 432;
  expect(await failure()).toContain("allows no more searches now");
  status = 500;
  expect(await failure()).toBe("Tavily failed with HTTP 500.");
  status = 200;
  expect(await failure()).toBe("Tavily sent an answer that is not usable.");
});

test("stops when the user stops, and does not follow a redirect with the key", async () => {
  let other = 0;
  await using server = Bun.serve({
    port: 0,
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/other") other++;
      if (pathname === "/slow") return new Promise<Response>(() => undefined);
      return Response.redirect("/other");
    },
  });
  const { href } = server.url;
  const stop = new AbortController();
  const slow = search(
    searchAt("TAVILY_API_KEY", `${href}slow`),
    { query: "x" },
    stop.signal,
  );
  stop.abort();
  await expect(slow).rejects.toThrow("Search cancelled by user.");
  await slow.catch(() => undefined);
  await expect(
    search(searchAt("TAVILY_API_KEY", `${href}moved`), { query: "x" }),
  ).rejects.toThrow();
  await Bun.sleep(50);
  expect(other).toBe(0);
});

test("asks before a query leaves, and never sends a secret", async () => {
  const tool = webSearchTool({ TAVILY_API_KEY: KEY })!;
  expect(await tool.approvalReason({ query: "bun" })).toBe(
    "Sends the query to Tavily. Check that it contains no private data.",
  );
  await expect(
    tool.approvalReason({ query: `who owns ghp_${"a1B2".repeat(9)}` }),
  ).rejects.toThrow("The query contains a secret.");
  await expect(
    tool.approvalReason({ query: "word ".repeat(76) }),
  ).rejects.toThrow("must have at most 75 words");
  // The same search in other words of the same kind is known already.
  const intent = (query: string) => tool.reuse?.({ query })?.intent;
  expect(intent("Bun  News")).toBe(intent("bun news"));
  expect(intent("bun news")).not.toBe(intent("bun"));
});
