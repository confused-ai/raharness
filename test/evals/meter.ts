/// <reference types="bun" />

/**
 * Stands between several harnesses and one model gateway. All of them are counted
 * in the same way, get the same model, share one limit, and never see the key.
 */
import type { HarnessConfig } from "../../src/types";
import { withCost } from "../../src/model/prices";
import { addUsage, noUsage, totalTokens, type Usage } from "../../src/usage";

export type Gateway = Pick<
  HarnessConfig,
  "provider" | "model" | "apiKey" | "baseUrl" | "headers" | "prices"
>;

export type Count = {
  usage: Usage;
  requests: number;
  /** Answers of the gateway that were no success, by status. */
  refusals: Record<string, number>;
  /** Models that were asked for instead of the one that is compared. */
  otherModels: string[];
  /** The largest request, in tokens. */
  largest: number;
  /** How the model was asked to think, as each harness chooses it. */
  thinking: string[];
  /** The folder of the tasks and their solutions was named in a request. */
  sawTasks: boolean;
};

const newCount = (): Count => ({
  usage: { ...noUsage(), cost: 0 },
  requests: 0,
  refusals: {},
  otherModels: [],
  largest: 0,
  thinking: [],
  sawTasks: false,
});

/** Usage as Anthropic's protocol tells it, in a whole answer or in its events. */
type RawUsage = Partial<
  Record<
    | "input_tokens"
    | "output_tokens"
    | "cache_read_input_tokens"
    | "cache_creation_input_tokens",
    number | null
  >
>;

/** Later events repeat or correct the earlier ones, so they are not added up. */
export function readUsage(answer: string): Usage | undefined {
  const found: RawUsage = {};
  let any = false;
  const take = (usage: RawUsage | null | undefined): void => {
    if (!usage) return;
    any = true;
    for (const [name, value] of Object.entries(usage))
      if (typeof value === "number")
        found[name as keyof RawUsage] = Math.max(
          found[name as keyof RawUsage] ?? 0,
          value,
        );
  };
  const parts = answer.trimStart().startsWith("{")
    ? [answer]
    : answer
        .split("\n")
        .filter((line) => line.startsWith("data:") && line.includes('"usage"'))
        .map((line) => line.slice("data:".length));
  for (const part of parts)
    try {
      const event = JSON.parse(part) as {
        usage?: RawUsage;
        message?: { usage?: RawUsage };
      };
      take(event.message?.usage);
      take(event.usage);
    } catch {
      // An answer that broke off in the middle of an event.
    }
  if (!any) return undefined;
  return {
    inputTokens: found.input_tokens ?? 0,
    outputTokens: found.output_tokens ?? 0,
    cacheReadTokens: found.cache_read_input_tokens ?? 0,
    cacheWriteTokens: found.cache_creation_input_tokens ?? 0,
  };
}

const refusal = (status: number, message: string): Response =>
  Response.json(
    { type: "error", error: { type: "invalid_request_error", message } },
    { status },
  );

export class Meter {
  private readonly counts = new Map<string, Count>();
  private readonly server: ReturnType<typeof Bun.serve>;
  /** In dollars, also for requests that nobody has asked about. */
  spent = 0;

  constructor(
    private readonly gateway: Gateway,
    private readonly limit: number,
  ) {
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch: (request) => this.forward(request),
    });
  }

  /** The address for one attempt, in place of that of the gateway. */
  address(attempt: string): string {
    return `http://127.0.0.1:${this.server.port}/${attempt}`;
  }

  count(attempt: string): Count {
    let count = this.counts.get(attempt);
    if (!count) this.counts.set(attempt, (count = newCount()));
    return count;
  }

  get isUsedUp(): boolean {
    return this.spent >= this.limit;
  }

  async stop(): Promise<void> {
    await this.server.stop(true);
  }

  private async forward(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const [, attempt = "", ...rest] = url.pathname.split("/");
    const path = rest.join("/");
    if (
      request.method !== "POST" ||
      !/^v1\/messages(\/count_tokens)?$/.test(path)
    )
      return refusal(404, "Not found.");
    if (this.isUsedUp)
      return refusal(400, "The spending limit of this comparison is reached.");

    const count = this.count(attempt);
    const body = (await request.json()) as {
      model?: string;
      thinking?: unknown;
      output_config?: unknown;
    };
    const { model } = this.gateway;
    if (body.model !== model) {
      if (body.model && !count.otherModels.includes(body.model))
        count.otherModels.push(body.model);
      body.model = model;
    }
    const thinking = JSON.stringify([body.thinking, body.output_config]);
    if (!count.thinking.includes(thinking)) count.thinking.push(thinking);
    const sent = JSON.stringify(body);
    if (sent.includes(import.meta.dir)) count.sawTasks = true;
    const headers = new Headers({
      "content-type": "application/json",
      "x-api-key": this.gateway.apiKey ?? "",
      ...this.gateway.headers,
    });
    for (const name of ["anthropic-version", "anthropic-beta", "accept"]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    // A harness that gives up stops the request, as it would without a meter.
    const answer = await fetch(`${this.gateway.baseUrl}/${path}${url.search}`, {
      method: "POST",
      headers,
      body: sent,
      signal: request.signal,
    });
    if (!answer.ok)
      count.refusals[answer.status] = (count.refusals[answer.status] ?? 0) + 1;
    const passed = new Headers(answer.headers);
    // The answer is passed on unpacked.
    passed.delete("content-encoding");
    passed.delete("content-length");
    if (path.endsWith("count_tokens") || !answer.ok || !answer.body)
      return new Response(answer.body, {
        status: answer.status,
        headers: passed,
      });

    count.requests++;
    const [toHarness, toMeter] = answer.body.tee();
    void this.measure(count, toMeter, sent.length);
    return new Response(toHarness, { status: answer.status, headers: passed });
  }

  private async measure(
    count: Count,
    answer: ReadableStream<Uint8Array>,
    sentChars: number,
  ): Promise<void> {
    let text = "";
    const decoder = new TextDecoder();
    try {
      for await (const chunk of answer)
        text += decoder.decode(chunk, { stream: true });
    } catch {
      // Stopped on the way. What was sent until then has its price.
    }
    // Without a word about usage, about four characters are one token.
    const usage = readUsage(text) ?? {
      ...noUsage(),
      inputTokens: Math.ceil(sentChars / 4),
    };
    const priced = withCost(usage, this.gateway);
    count.usage = addUsage(count.usage, priced);
    count.largest = Math.max(
      count.largest,
      totalTokens(usage) - usage.outputTokens,
    );
    this.spent += priced.cost ?? 0;
  }
}
