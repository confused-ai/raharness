import { afterEach, expect, test } from "bun:test";
import { Meter, readUsage, type Gateway } from "./evals/meter";

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const event = (data: object): string =>
  `event: x\ndata: ${JSON.stringify(data)}\n\n`;

const STREAM =
  event({
    type: "message_start",
    message: {
      usage: {
        input_tokens: 10,
        cache_read_input_tokens: 200,
        cache_creation_input_tokens: 30,
        output_tokens: 1,
      },
    },
  }) +
  event({ type: "content_block_delta", delta: { text: '"usage"' } }) +
  event({ type: "message_delta", usage: { output_tokens: 1_000_000 } });

/** A gateway that keeps what it was sent. */
function startMeter(limit: number) {
  const seen: { key: string | null; body: Record<string, unknown> }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      seen.push({
        key: request.headers.get("x-api-key"),
        body: (await request.json()) as Record<string, unknown>,
      });
      return new Response(STREAM, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  const gateway: Gateway = {
    provider: "anthropic",
    model: "the-model",
    apiKey: "secret",
    baseUrl: `http://127.0.0.1:${server.port}`,
    headers: {},
    prices: new Map([
      ["the-model", { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }],
    ]),
  };
  const meter = new Meter(gateway, limit);
  stops.push(
    () => meter.stop(),
    () => server.stop(true),
  );
  const ask = (attempt: string, path = "v1/messages") =>
    fetch(`${meter.address(attempt)}/${path}`, {
      method: "POST",
      headers: { "x-api-key": "none" },
      body: JSON.stringify({ model: "another", messages: [] }),
    });
  return { meter, seen, ask };
}

test("usage is read from a stream and from a whole answer", () => {
  const usage = {
    inputTokens: 10,
    outputTokens: 1_000_000,
    cacheReadTokens: 200,
    cacheWriteTokens: 30,
  };
  expect(readUsage(STREAM)).toEqual(usage);
  expect(
    readUsage(JSON.stringify({ usage: { input_tokens: 5, output_tokens: 6 } })),
  ).toEqual({
    inputTokens: 5,
    outputTokens: 6,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  });
  expect(readUsage("event: ping\n\n")).toBeUndefined();
});

test("every harness gets the same model, and none gets the key", async () => {
  const { meter, seen, ask } = startMeter(100);
  const answer = await ask("one");
  expect(await answer.text()).toBe(STREAM);
  await Bun.sleep(20);
  expect(seen).toEqual([
    { key: "secret", body: { model: "the-model", messages: [] } },
  ]);
  expect(meter.count("one")).toMatchObject({
    requests: 1,
    otherModels: ["another"],
    largest: 240,
  });
  expect(meter.spent).toBeCloseTo(2, 3);
  expect(meter.count("two").requests).toBe(0);
});

test("nothing is sent any more once the limit is reached", async () => {
  const { meter, seen, ask } = startMeter(1.5);
  await (await ask("one")).text();
  await Bun.sleep(20);
  expect(meter.isUsedUp).toBe(true);
  expect((await ask("two")).status).toBe(400);
  expect((await ask("two", "v1/files")).status).toBe(404);
  expect(seen).toHaveLength(1);
});
