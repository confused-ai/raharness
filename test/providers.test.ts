import { generateText } from "ai";
import { beforeAll, expect, test } from "bun:test";
import { newConversation } from "../src/agent/history";
import { runAgentTurn } from "../src/agent/turn";
import { loadConfig } from "../src/config";
import { inConversation } from "../src/model/conversation";
import { listModels } from "../src/model/model-list";
import { lookUpModel } from "../src/model/model-info";
import { toModelMessages } from "../src/model/messages";
import {
  PROVIDER_NAMES,
  connectModel,
  providerInfo,
} from "../src/model/providers";
import type { Message } from "../src/types";
import {
  enterWorkspace,
  start,
  startModel,
  stop,
  textBlock,
  toolBlock,
} from "./support";

type Protocol = {
  toolCall: string | Uint8Array<ArrayBuffer>;
  answer: string | Uint8Array<ArrayBuffer>;
  /** Text that the second request must contain: the tool's result, in its own form. */
  result: string | RegExp;
};

const data = (...events: unknown[]): string =>
  events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
const INPUT = { expression: "6*7" };
const CALL_ID = "call_1";

const chat = (delta: object, reason: string): string => {
  const usage = { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 };
  return (
    data(
      {
        id: "1",
        created: 1,
        model: "m",
        choices: [{ index: 0, delta, finish_reason: null }],
      },
      {
        id: "1",
        created: 1,
        model: "m",
        choices: [{ index: 0, delta: {}, finish_reason: reason }],
        usage,
        x_groq: { usage },
      },
    ) + "data: [DONE]\n\n"
  );
};

const chatCompletions: Protocol = {
  toolCall: chat(
    {
      role: "assistant",
      tool_calls: [
        {
          index: 0,
          id: CALL_ID,
          type: "function",
          function: { name: "calculate", arguments: JSON.stringify(INPUT) },
        },
      ],
    },
    "tool_calls",
  ),
  answer: chat({ role: "assistant", content: "42!" }, "stop"),
  result: /"role":"tool".*"42"|"42".*"role":"tool"/,
};

const responses = (
  item: Record<string, unknown>,
  ...deltas: object[]
): string =>
  data(
    {
      type: "response.created",
      response: {
        id: "r",
        created_at: 1,
        model: "m",
        object: "response",
        output: [],
      },
    },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: {
        ...item,
        status: "in_progress",
        ...(item.type === "function_call"
          ? { arguments: "" }
          : { content: [] }),
      },
    },
    ...deltas,
    {
      type: "response.output_item.done",
      output_index: 0,
      item: { ...item, status: "completed" },
    },
    {
      type: "response.completed",
      response: {
        id: "r",
        created_at: 1,
        model: "m",
        object: "response",
        status: "completed",
        output: [],
        usage: {
          input_tokens: 10,
          output_tokens: 2,
          total_tokens: 12,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 0 },
        },
      },
    },
  );

const openAIResponses: Protocol = {
  toolCall: responses(
    {
      type: "function_call",
      id: "fc_1",
      call_id: CALL_ID,
      name: "calculate",
      arguments: JSON.stringify(INPUT),
    },
    {
      type: "response.function_call_arguments.delta",
      item_id: "fc_1",
      output_index: 0,
      delta: JSON.stringify(INPUT),
    },
  ),
  answer: responses(
    {
      type: "message",
      id: "msg_1",
      role: "assistant",
      content: [
        { type: "output_text", text: "42!", annotations: [], logprobs: [] },
      ],
    },
    {
      type: "response.output_text.delta",
      item_id: "msg_1",
      output_index: 0,
      content_index: 0,
      delta: "42!",
      logprobs: [],
    },
  ),
  result: '"type":"function_call_output","call_id":"call_1","output":"42"',
};

const gemini = (part: object): string =>
  data({
    candidates: [
      { content: { role: "model", parts: [part] }, finishReason: "STOP" },
    ],
    usageMetadata: {
      promptTokenCount: 10,
      candidatesTokenCount: 2,
      totalTokenCount: 12,
    },
  });

const google: Protocol = {
  toolCall: gemini({ functionCall: { name: "calculate", args: INPUT } }),
  answer: gemini({ text: "42!" }),
  result: /"functionResponse":\{[^}]*"calculate".*42/,
};

const usage = { input_tokens: 10, output_tokens: 0 };
const anthropic: Protocol = {
  toolCall: start(usage) + toolBlock("calculate", INPUT) + stop("tool_use", 2),
  answer: start(usage) + textBlock("42!") + stop("end_turn", 2),
  result: /"type":"tool_result".*42/,
};

const finish = (reason: string) => ({
  type: "finish",
  finishReason: { unified: reason, raw: reason },
  usage: {
    inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 2, text: 2, reasoning: 0 },
  },
});
const gateway: Protocol = {
  toolCall: data(
    { type: "stream-start", warnings: [] },
    {
      type: "tool-call",
      toolCallId: CALL_ID,
      toolName: "calculate",
      input: JSON.stringify(INPUT),
    },
    finish("tool-calls"),
  ),
  answer: data(
    { type: "stream-start", warnings: [] },
    { type: "text-start", id: "0" },
    { type: "text-delta", id: "0", delta: "42!" },
    { type: "text-end", id: "0" },
    finish("stop"),
  ),
  result: /"type":"tool-result".*42/,
};

/** One message in AWS's binary event stream format. */
function awsEvent(type: string, body: object): Buffer<ArrayBuffer> {
  const uint = (value: number, bytes: number) => {
    const buffer = Buffer.alloc(bytes);
    buffer.writeUIntBE(value, 0, bytes);
    return buffer;
  };
  const STRING = 7;
  const headers = Buffer.concat(
    Object.entries({
      ":event-type": type,
      ":content-type": "application/json",
      ":message-type": "event",
    }).flatMap(([name, value]) => [
      uint(name.length, 1),
      Buffer.from(name),
      uint(STRING, 1),
      uint(value.length, 2),
      Buffer.from(value),
    ]),
  );
  const payload = Buffer.from(JSON.stringify(body));
  const sizes = Buffer.concat([
    uint(16 + headers.length + payload.length, 4),
    uint(headers.length, 4),
  ]);
  const message = Buffer.concat([
    sizes,
    uint(Bun.hash.crc32(sizes), 4),
    headers,
    payload,
  ]);
  return Buffer.concat([message, uint(Bun.hash.crc32(message), 4)]);
}

const converse = (stopReason: string, delta: object, start?: object) =>
  Buffer.concat([
    awsEvent("messageStart", { role: "assistant" }),
    ...(start
      ? [awsEvent("contentBlockStart", { contentBlockIndex: 0, start })]
      : []),
    awsEvent("contentBlockDelta", { contentBlockIndex: 0, delta }),
    awsEvent("contentBlockStop", { contentBlockIndex: 0 }),
    awsEvent("messageStop", { stopReason }),
    awsEvent("metadata", {
      usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
    }),
  ]);

const bedrock: Protocol = {
  toolCall: converse(
    "tool_use",
    { toolUse: { input: JSON.stringify(INPUT) } },
    { toolUse: { toolUseId: CALL_ID, name: "calculate" } },
  ),
  answer: converse("end_turn", { text: "42!" }),
  result: /"toolResult":\{.*42/,
};

const PROTOCOLS: Record<string, Protocol> = {
  anthropic,
  openai: openAIResponses,
  azure: openAIResponses,
  xai: openAIResponses,
  google,
  vertex: google,
  bedrock,
  mistral: chatCompletions,
  groq: chatCompletions,
  deepseek: chatCompletions,
  vercel: gateway,
  opencode: chatCompletions,
  "opencode-go": chatCompletions,
  openrouter: chatCompletions,
  together: chatCompletions,
  fireworks: chatCompletions,
  cerebras: chatCompletions,
  ollama: chatCompletions,
  lmstudio: chatCompletions,
  "openai-compatible": chatCompletions,
};

beforeAll(async () => void (await enterWorkspace()));

test("every provider is tested", () =>
  expect(Object.keys(PROTOCOLS).sort()).toEqual([...PROVIDER_NAMES].sort()));

for (const [name, protocol] of Object.entries(PROTOCOLS))
  test(`${name}: calls a tool and uses its result`, async () => {
    using model = startModel([[protocol.toolCall], [protocol.answer]]);
    const provider = PROVIDER_NAMES.find((known) => known === name)!;
    const { keyName } = providerInfo(provider);
    const config = loadConfig({
      AI_MODEL: `${name}:some-model`,
      [`${name.toUpperCase().replaceAll("-", "_")}_BASE_URL`]: model.url,
      ...(keyName && { [keyName]: "the-key" }),
      // Must not reach any other provider.
      ...(name !== "anthropic" && {
        BASE_URL: "http://localhost:1",
        AUTH_TOKEN: "gateway-token",
      }),
      MAX_RETRIES: "0",
    });

    const turn = await runAgentTurn(config, newConversation(), "what is 6*7?");

    expect(turn.text).toBe("42!");
    expect(turn.conversation.usage).toMatchObject({
      inputTokens: 20,
      outputTokens: 4,
    });
    expect(model.requests).toHaveLength(2);
    expect(JSON.stringify(model.requests[1])).toMatch(protocol.result);
    const headers = JSON.stringify(model.headers[0]);
    if (keyName) expect(headers).toContain("the-key");
    expect(headers).not.toContain("gateway-token");
  });

test("marks what to cache on Bedrock only for Claude", async () => {
  const connect = (model: string) =>
    connectModel(loadConfig({ AI_MODEL: `bedrock:${model}` }));
  expect((await connect("us.anthropic.claude-x")).cacheMark).toBeDefined();
  expect((await connect("meta.llama")).cacheMark).toBeUndefined();
});

test("explains what is missing from the provider's settings", () => {
  const load = (env: Record<string, string>) => () => loadConfig(env);
  expect(load({ AI_MODEL: "openai:gpt" })).toThrow(
    "OPENAI_API_KEY is required",
  );
  expect(load({ AI_MODEL: "nope:gpt" })).toThrow("Unknown provider 'nope'");
  expect(load({ AI_MODEL: "openai:" })).toThrow("must name a model");
  expect(load({ AI_MODEL: "openai-compatible:m" })).toThrow(
    "OPENAI_COMPATIBLE_BASE_URL is required",
  );
  expect(
    load({
      AI_MODEL: "openai:gpt",
      OPENAI_API_KEY: "k",
      OPENAI_BASE_URL: "http://example.com",
    }),
  ).toThrow("must use HTTPS");
  expect(load({})).toThrow("AUTH_TOKEN is required");
});

test("a model name may contain colons", () => {
  expect(loadConfig({ AI_MODEL: "ollama:qwen3:8b" })).toMatchObject({
    provider: "ollama",
    model: "qwen3:8b",
  });
  expect(
    loadConfig({
      AI_MODEL: "us.anthropic.claude-v1:0",
      AUTH_TOKEN: "t",
      BASE_URL: "http://localhost:1",
    }),
  ).toMatchObject({ provider: "anthropic", model: "us.anthropic.claude-v1:0" });
});

test("replaces tool call ids that the provider would reject", () => {
  const messages: Message[] = [
    {
      role: "assistant",
      content: [
        {
          type: "tool_use",
          id: "toolu_01ABCDEF",
          name: "calculate",
          input: {},
        },
      ],
    },
    {
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "toolu_01ABCDEF", content: "1" },
      ],
    },
  ];
  const ids = (toolCallId?: RegExp) =>
    toModelMessages(messages, { toolCallId }).map(
      ({ content }) => (content[0] as any).toolCallId,
    );
  expect(ids()).toEqual(["toolu_01ABCDEF", "toolu_01ABCDEF"]);
  const [call, result] = ids(/^[a-zA-Z0-9]{9}$/);
  expect(call).toMatch(/^[a-zA-Z0-9]{9}$/);
  expect(result).toBe(call);
});

test("asks each OpenCode model in its maker's protocol", async () => {
  const paths: string[] = [];
  using recorder = Bun.serve({
    port: 0,
    fetch(request) {
      paths.push(new URL(request.url).pathname);
      return new Response("no", { status: 400 });
    },
  });
  const config = (name: string) =>
    loadConfig({
      AI_MODEL: `opencode:${name}`,
      OPENCODE_BASE_URL: `http://localhost:${recorder.port}`,
      OPENCODE_API_KEY: "the-key",
    });
  for (const name of ["claude-x", "qwen-x", "gemini-x", "gpt-x", "glm-x"]) {
    const { model: language } = await connectModel(config(name));
    await generateText({ model: language, prompt: "hi", maxRetries: 0 }).catch(
      () => undefined,
    );
  }
  expect(paths).toEqual([
    "/anthropic/v1/messages",
    "/anthropic/v1/messages",
    "/google/v1beta/models/gemini-x:generateContent",
    "/openai/v1/responses",
    "/openai/v1/chat/completions",
  ]);
});

test("tells OpenCode the app and the conversation", async () => {
  using model = startModel([[chatCompletions.answer]]);
  const config = loadConfig({
    AI_MODEL: "opencode-go:some-model",
    OPENCODE_GO_BASE_URL: model.url,
    OPENCODE_API_KEY: "the-key",
  });

  await inConversation("conversation-1", () =>
    runAgentTurn(config, newConversation(), "hi"),
  );

  expect(model.headers[0]!["x-opencode-session"]).toBe("conversation-1");
  expect(model.headers[0]!["user-agent"]).toStartWith("raharness/1.0");
});

test("offers only the OpenCode models that another app can use", async () => {
  const entry = (id: string, type: string, price: number) => ({
    id,
    type,
    cost: { text: { input: { price } } },
    limit: { context: 1000, output: 100 },
  });
  using server = Bun.serve({
    port: 0,
    fetch: (request) =>
      new URL(request.url).pathname === "/v1/models"
        ? Response.json({
            data: [
              entry("paid", "chat", 1),
              entry("free", "chat", 0),
              entry("vectors", "embedding", 1),
            ],
          })
        : new Response("not found", { status: 404 }),
  });
  const baseUrl = `http://localhost:${server.port}`;

  expect(await listModels("opencode", { baseUrl })).toEqual(["paid"]);
  // Go's free models come with the subscription.
  expect(await listModels("opencode-go", { baseUrl })).toEqual([
    "paid",
    "free",
  ]);
  const config = loadConfig({
    AI_MODEL: "opencode:paid",
    OPENCODE_BASE_URL: baseUrl,
    OPENCODE_API_KEY: "the-key",
  });
  expect(await lookUpModel(config)).toEqual({
    contextTokens: 1000,
    outputTokens: 100,
  });
});
