import { beforeAll, expect, test } from "bun:test";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { requestModel, type ModelRequest } from "../src/model/client";
import {
  blockEnd,
  enterWorkspace,
  sse,
  start,
  startModel,
  stop,
  testConfig,
  textBlock,
  toolBlock,
} from "./support";
import { responseText, type HarnessConfig, type Message } from "../src/types";

const messages: Message[] = [{ role: "user", content: "hi" }];
const overloaded = sse({
  type: "error",
  error: { type: "overloaded_error", message: "Overloaded" },
});

const ask = (config: HarnessConfig, request: Partial<ModelRequest> = {}) =>
  requestModel(config, {
    system: "Be brief.",
    messages,
    tools: [],
    requestId: "test",
    ...request,
  });

beforeAll(async () => void (await enterWorkspace()));

test("keeps every event wherever the stream is split", async () => {
  const stream = textBlock("HELLO WORLD") + stop("end_turn");
  // Around each line end, plus inside each line.
  const splits = [...stream.matchAll(/\n/g)].flatMap(({ index }) => [
    index - 5,
    index,
    index + 1,
  ]);
  for (const at of splits) {
    using model = startModel([[stream.slice(0, at), stream.slice(at)]]);
    const response = await ask(model.config());
    expect(responseText(response)).toBe("HELLO WORLD");
    expect(response.stop_reason).toBe("end_turn");
  }
});

test("reports a mid-stream error instead of returning partial text", async () => {
  using model = startModel([[textBlock("partial"), overloaded]]);
  await expect(ask(model.config())).rejects.toThrow("overloaded_error");
  expect(model.requests).toHaveLength(1);
});

test("reports a stream that ends early", async () => {
  using model = startModel([[textBlock("partial")]]);
  await expect(ask(model.config())).rejects.toThrow(
    "ended before the response was complete",
  );
});

test("retries a failed stream when no text was shown yet", async () => {
  using model = startModel([
    [overloaded],
    [textBlock("ok") + stop("end_turn")],
  ]);
  const shown: string[] = [];
  await ask(model.config(), { onText: (text) => shown.push(text) });
  expect(shown).toEqual(["ok"]);
  expect(model.requests).toHaveLength(2);
});

test("retries when the connection drops", async () => {
  let connections = 0;
  const body = textBlock("ok") + stop("end_turn");
  const server = createServer((socket) => {
    connections++;
    const first = connections === 1;
    socket.on("error", () => undefined);
    socket.once("data", () => {
      if (first) socket.destroy();
      else
        socket.end(
          `HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`,
        );
    });
  });
  await new Promise<void>((ready) => server.listen(0, ready));
  try {
    const { port } = server.address() as AddressInfo;
    const response = await ask(
      // Not "localhost": Bun may open an IPv4 and an IPv6 connection for that.
      testConfig(`http://127.0.0.1:${port}`),
    );
    expect(responseText(response)).toBe("ok");
    expect(connections).toBe(2);
  } finally {
    server.close();
  }
});

test("times out on silence, not on total streaming time", async () => {
  const slow = [..."abcdefghijklmnopqrst"].map((letter) => `: ${letter}\n\n`);
  using model = startModel([[...slow, textBlock("ok") + stop("end_turn")]]);
  const response = await ask(
    model.config({ requestTimeoutMs: 150, maxRetries: 0 }),
  );
  expect(responseText(response)).toBe("ok");
});

/** Nothing comes for longer than the timeout below, as while a model thinks. */
const silent = ["", "", "", "", "", "", "", "", "", "", "", ""];

/** Without this, a gateway sends nothing at all while the model thinks. */
const shownThinking = { type: "adaptive", display: "summarized" };

test("asks to see the thoughts of a model that hides them", async () => {
  using model = startModel(() => [textBlock("ok") + stop("end_turn")]);
  const thinking = async (overrides: Partial<HarnessConfig>) => {
    await ask(model.config(overrides));
    return (model.requests.at(-1) as { thinking?: object }).thinking;
  };
  expect(await thinking({ model: "claude-haiku-5-5" })).toEqual(shownThinking);
  expect(await thinking({ model: "claude-haiku-4-5" })).toBeUndefined();
  expect(
    await thinking({
      model: "claude-haiku-5-5",
      modelSettings: { reasoning: "none" },
    }),
  ).not.toEqual(shownThinking);
});

test("leaves out earlier thoughts when Claude should answer without", async () => {
  const conversation: Message[] = [
    { role: "user", content: "hi" },
    {
      role: "assistant",
      content: [
        {
          type: "thinking",
          thinking: "hmm",
          providerMetadata: { anthropic: { signature: "SIG" } },
        },
        { type: "tool_use", id: "call_1", name: "calculate", input: {} },
      ],
    },
    {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "call_1", content: "2" }],
    },
  ];
  using model = startModel([silent, [textBlock("ok") + stop("end_turn")]]);
  await ask(
    model.config({ model: "claude-haiku-5-5", requestTimeoutMs: 100 }),
    {
      messages: conversation,
    },
  );
  const [first, second] = model.requests.map((each) => JSON.stringify(each));
  expect(first).toContain("SIG");
  expect(second).not.toContain("SIG");
  expect(second).toContain("call_1");
  // They are there again in the next turn.
  expect(JSON.stringify(conversation)).toContain("SIG");
});

test("gives up when a model is silent without thinking too", async () => {
  using model = startModel(() => silent);
  const config = model.config({ requestTimeoutMs: 100, maxRetries: 4 });
  await expect(ask(config)).rejects.toThrow("no data");
  expect(model.requests).toHaveLength(2);
});

test("asks a model that thinks for too long to answer without", async () => {
  using model = startModel([silent, [textBlock("ok") + stop("end_turn")]]);
  const warnings: string[] = [];
  const response = await ask(model.config({ requestTimeoutMs: 100 }), {
    onWarning: (warning) => warnings.push(warning),
  });
  expect(responseText(response)).toBe("ok");
  const [first, second] = model.requests as { thinking?: object }[];
  expect(first.thinking).toEqual(shownThinking);
  expect(second.thinking).toEqual({ type: "disabled" });
  expect(warnings).toEqual([expect.stringContaining("without thinking")]);
});

test("knows a content filter by the name that a gateway gives it", async () => {
  using model = startModel([[textBlock("half") + stop("content_filter")]]);
  expect((await ask(model.config())).stop_reason).toBe("refusal");
});

test("notices when a gateway gave up on a silent model", async () => {
  const idle = sse({
    type: "error",
    error: {
      type: "api_error",
      message: "stream idle timeout: no data received within configured window",
    },
  });
  using model = startModel([[idle], [textBlock("ok") + stop("end_turn")]]);
  await ask(model.config());
  expect(model.requests[1]).toHaveProperty("thinking", { type: "disabled" });
});

test("goes back to the settings as they were if the model refuses that", async () => {
  let count = 0;
  const answer = [textBlock("ok") + stop("end_turn")];
  // The second request gets an error with status 400.
  const replies = () => [silent, undefined, answer][count++];
  using model = startModel(replies, "thinking cannot be disabled");
  const config = model.config({ requestTimeoutMs: 100 });
  expect(responseText(await ask(config))).toBe("ok");
  expect(model.requests[2]).toHaveProperty("thinking", shownThinking);

  // With no attempt left, the user reads about the silence, not the setting.
  count = 0;
  await expect(ask({ ...config, maxRetries: 1 })).rejects.toThrow("no data");
});

test("keeps thinking text and its signature", async () => {
  const delta = (value: object) =>
    sse({ type: "content_block_delta", index: 0, delta: value });
  using model = startModel([
    [
      sse({
        type: "content_block_start",
        index: 0,
        content_block: { type: "thinking", thinking: "", signature: "" },
      }) +
        delta({ type: "thinking_delta", thinking: "hmm" }) +
        delta({ type: "signature_delta", signature: "SIG" }) +
        blockEnd(0) +
        textBlock("hi", 1) +
        stop("end_turn"),
    ],
  ]);
  const response = await ask(model.config());
  expect(response.content[0]).toEqual({
    type: "thinking",
    thinking: "hmm",
    providerMetadata: { anthropic: { signature: "SIG" } },
  });
});

test("marks a call with malformed input, unless the output limit cut it off", async () => {
  const cut = toolBlock("write_file", null, 0, '{"path":"a');
  using model = startModel([
    [cut + stop("tool_use")],
    [cut + stop("max_tokens")],
  ]);
  const broken = await ask(model.config());
  expect(broken.content[0]).toMatchObject({
    type: "tool_use",
    input: {},
    problem: "it stops in the middle of a text",
  });
  const cutOff = await ask(model.config());
  expect(cutOff.stop_reason).toBe("max_tokens");
  expect(cutOff.content[0]).toMatchObject({ type: "tool_use", input: {} });
  expect(cutOff.content[0]).not.toHaveProperty("problem");
});

test("reads token usage from the stream", async () => {
  using model = startModel([
    [
      start({
        input_tokens: 5,
        cache_read_input_tokens: 900,
        cache_creation_input_tokens: 40,
        output_tokens: 1,
      }) +
        textBlock("ok") +
        stop("end_turn", 12),
    ],
  ]);
  const { usage } = await ask(model.config());
  expect(usage).toEqual({
    inputTokens: 5,
    outputTokens: 12,
    cacheReadTokens: 900,
    cacheWriteTokens: 40,
    cost: expect.any(Number),
  });
});

test("marks the system prompt and the last two user messages for caching", async () => {
  using model = startModel([[textBlock("ok") + stop("end_turn")]]);
  const conversation: Message[] = ["one", "two", "three"].flatMap((text) => [
    { role: "user", content: text },
    { role: "assistant", content: [{ type: "text", text: "ok" }] },
  ]);
  conversation.pop();
  const before = structuredClone(conversation);
  await ask(model.config(), { messages: conversation });
  const [request] = model.requests;
  expect(request.system[0].cache_control).toEqual({ type: "ephemeral" });
  expect(
    request.messages.map((message) =>
      JSON.stringify(message).includes("cache_control"),
    ),
  ).toEqual([false, false, true, false, true]);
  expect(conversation).toEqual(before);
});
