import { expect, test } from "bun:test";
import type { HarnessConfig } from "../src/types";
import { connectionWarmer } from "../src/model/warm";

const config = (provider: string, baseUrl?: string) =>
  ({ provider, baseUrl }) as HarnessConfig;

const warmer = () => {
  const sent: [string, RequestInit][] = [];
  const warm = connectionWarmer(async (url, init) => sent.push([url, init]));
  return { sent, warm };
};

test("opens the connection with a request that has no key and no content", () => {
  const { sent, warm } = warmer();
  warm(config("anthropic", "https://gateway.example.com/v1"), 0);
  const [[url, init]] = sent;
  expect(url).toBe("https://gateway.example.com");
  expect(init.method).toBe("HEAD");
  expect(init.headers).toBeUndefined();
  expect(init.body).toBeUndefined();
});

test("does not open it again while it is still open", () => {
  const { sent, warm } = warmer();
  const gateway = config("anthropic", "https://gateway.example.com/v1");
  for (const now of [0, 100, 19_000]) warm(gateway, now);
  expect(sent).toHaveLength(1);
  warm(gateway, 21_000);
  expect(sent).toHaveLength(2);
  // Another model may be on another server.
  warm(config("openrouter"), 21_100);
  expect(sent.at(-1)![0]).toBe("https://openrouter.ai");
});

test("leaves out servers without TLS, and unknown addresses", () => {
  const { sent, warm } = warmer();
  warm(config("ollama"), 0);
  warm(config("openai-compatible", "http://192.168.1.2:8080/v1"), 0);
  warm(config("anthropic"), 0);
  expect(sent).toHaveLength(0);
});

test("a server that cannot be reached does no harm", async () => {
  const warm = connectionWarmer(() => Promise.reject(new Error("unreachable")));
  warm(config("anthropic", "https://gateway.example.com"), 0);
  await Bun.sleep(0);
});
