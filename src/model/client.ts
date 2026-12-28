import { jsonSchema, streamText, type CallWarning, type ToolSet } from "ai";
import { setTimeout as sleep } from "node:timers/promises";
import { logEvent } from "../logger";
import { settingFor } from "../settings";
import type { ToolDefinition } from "../tools/tool";
import type { Glimpse, HarnessConfig, Message, ModelResponse } from "../types";
import { ModelError, retryDelay, toModelError } from "./errors";
import { toModelMessages, withoutThoughts } from "./messages";
import { monitorBytes } from "./monitored-fetch";
import { withCost } from "./prices";
import { profileOf, thinksByDefault } from "./profile";
import { connectModel } from "./providers";
import { repairReply, type Repair } from "./repair";
import { readResponse } from "./response";
import { WrittenCallFilter } from "./text-calls";

const MAX_RESPONSE_BYTES = 50_000_000;

/** Shared by requests of which each would think as long as the one before. */
export type Thinking = { isOff: boolean };

export type ModelRequest = {
  system: string;
  messages: Message[];
  tools: ToolDefinition[];
  onText?: (text: string) => void;
  onGlimpse?: (glimpse: Glimpse) => void;
  /** Called when the model does not support a setting that was made. */
  onWarning?: (warning: string) => void;
  /** Called for each tool call that was not quite right, but could be used. */
  onRepair?: (repair: Repair) => void;
  signal?: AbortSignal;
  requestId: string;
  /** Turned off here when the model thinks for too long. */
  thinking?: Thinking;
};

// The SDK would print its warnings in the middle of the conversation.
globalThis.AI_SDK_LOG_WARNINGS = ({ warnings, provider, model }) => {
  for (const warning of warnings)
    logEvent("warn", "model.sdk_warning", "sdk", {
      provider,
      model,
      // Never the full text: it can quote the conversation.
      warning: warning.type,
      feature: "feature" in warning ? warning.feature : undefined,
    });
};

/** What to tell the user, if it is about a setting that they can change. */
function settingWarning(
  warning: CallWarning,
  model: string,
): string | undefined {
  if (warning.type !== "unsupported" && warning.type !== "compatibility")
    return undefined;
  const name = settingFor(warning.feature);
  if (!name) return undefined;
  return `${name} does not fully work with ${model}: ${warning.details ?? "it is ignored."}`;
}

/** Our own checks decide what is valid input, so that the model gets to see why. */
function toToolSet(definitions: ToolDefinition[]): ToolSet {
  return Object.fromEntries(
    definitions.map(({ name, description, inputSchema }) => [
      name,
      { description, inputSchema: jsonSchema(inputSchema) },
    ]),
  );
}

/** Sends the request once. Fails when the provider stays silent for too long. */
async function streamOnce(
  config: HarnessConfig,
  {
    system,
    messages,
    tools,
    onWarning,
    onGlimpse,
    signal,
    requestId,
  }: ModelRequest,
  onText: (text: string) => void,
  withoutThinking: boolean,
): Promise<ModelResponse> {
  const { requestTimeoutMs } = config;
  const connected = await connectModel(config);
  // With an effort that the user chose, the SDK asks for this by itself.
  const showsThinking =
    !withoutThinking &&
    config.modelSettings.reasoning === undefined &&
    thinksByDefault(config.model);
  const dropsThoughts =
    (withoutThinking || config.modelSettings.reasoning === "none") &&
    connected.visibleThinking !== undefined &&
    /claude/i.test(config.model);
  const controller = new AbortController();
  // Limits silence, not total time: long replies may stream for minutes.
  const silence = setTimeout(
    () =>
      controller.abort(
        new ModelError(`Model API sent no data for ${requestTimeoutMs} ms.`, {
          transient: true,
          isSilence: true,
        }),
      ),
    requestTimeoutMs,
  );
  let received = 0;
  const onBytes = (count: number): void => {
    silence.refresh();
    received += count;
    if (received > MAX_RESPONSE_BYTES)
      controller.abort(
        new ModelError(
          `Model stream exceeded the ${MAX_RESPONSE_BYTES / 1_000_000} MB response limit.`,
        ),
      );
  };

  try {
    return await monitorBytes(onBytes, () => {
      const { stream } = streamText({
        model: connected.model,
        instructions: {
          role: "system",
          content: system,
          providerOptions: connected.cacheMark,
        },
        messages: toModelMessages(
          dropsThoughts ? withoutThoughts(messages) : messages,
          connected,
        ),
        tools: toToolSet(tools),
        ...config.modelSettings,
        ...(withoutThinking && { reasoning: "none" as const }),
        maxOutputTokens: profileOf(config).maxOutputTokens,
        // Retries are up to requestModel, which knows if text was shown already.
        maxRetries: 0,
        headers: { ...config.headers, "x-request-id": requestId },
        providerOptions: {
          ...connected.options,
          ...(showsThinking && connected.visibleThinking),
        },
        abortSignal: signal
          ? AbortSignal.any([controller.signal, signal])
          : controller.signal,
        // The stream reports errors too; by default they are also printed.
        onError: () => undefined,
      });
      return readResponse(
        stream,
        onText,
        (warnings) => {
          for (const warning of warnings) {
            // Only about what the user set, not about what a new attempt changes.
            const isOurs =
              withoutThinking &&
              "feature" in warning &&
              settingFor(warning.feature) === "effort";
            if (isOurs) continue;
            const text = settingWarning(warning, config.model);
            if (text) onWarning?.(text);
          }
        },
        onGlimpse,
      );
    });
  } catch (error) {
    if (signal?.aborted)
      throw new ModelError("Model request cancelled by user.", {
        cause: error,
      });
    throw toModelError(
      controller.signal.aborted ? controller.signal.reason : error,
    );
  } finally {
    clearTimeout(silence);
    // Closes the connection when giving up on a reply part-way through.
    controller.abort();
  }
}

/**
 * Asks the model for one reply, and tries again after temporary failures. Some
 * models think for minutes without a sign of it, until a timeout here or at a
 * gateway ends that. They would do the same again, so they are then asked to
 * answer without thinking.
 */
export async function requestModel(
  config: HarnessConfig,
  request: ModelRequest,
): Promise<ModelResponse> {
  const { signal, requestId, thinking = { isOff: false } } = request;
  let silence: ModelError | undefined;
  for (let attempt = 0; ; attempt++) {
    const startedAt = Date.now();
    const log = (
      level: "info" | "warn" | "error",
      event: string,
      details: Parameters<typeof logEvent>[3] = {},
    ): void =>
      logEvent(level, event, requestId, {
        attempt: attempt + 1,
        duration_ms: Date.now() - startedAt,
        ...details,
      });
    let textShown = false;
    const show = (text: string): void => {
      if (text) textShown = true;
      request.onText?.(text);
    };
    const readsText =
      request.tools.length > 0 && profileOf(config).toolCalls === "text";
    const filter = readsText ? new WrittenCallFilter(show) : undefined;

    try {
      log("info", "model.request_started", {
        provider: config.provider,
        model: config.model,
        tool_count: request.tools.length,
        without_thinking: thinking.isOff || undefined,
      });
      const response = await streamOnce(
        config,
        request,
        (text) => (filter ? filter.add(text) : show(text)),
        thinking.isOff,
      );
      const usage = withCost(response.usage, config);
      log("info", "model.response_finished", {
        stop_reason: response.stop_reason,
        input_tokens: usage.inputTokens,
        output_tokens: usage.outputTokens,
        cache_read_tokens: usage.cacheReadTokens,
        cache_write_tokens: usage.cacheWriteTokens,
      });
      const repaired = repairReply(
        { ...response, usage },
        request.tools,
        readsText,
      );
      for (const repair of repaired.repairs) {
        const { tool, kinds } = repair;
        log("info", "tool.repaired", { tool, kinds: kinds.join(",") });
        request.onRepair?.(repair);
      }
      filter?.end(repaired.written);
      return repaired.response;
    } catch (caught) {
      const error = toModelError(caught);
      if (signal?.aborted) {
        log("info", "model.request_cancelled");
        throw error;
      }
      // Tools only run after a complete response, so retrying is safe until
      // text has been shown; after that it would duplicate output.
      const refused = thinking.isOff && error.mayRefuseSettings;
      // It is not the thinking then, so waiting that long again will not help.
      const isStuck = error.isSilence && silence && thinking.isOff;
      const canRetry = (error.transient || refused) && !textShown && !isStuck;
      if (!canRetry || attempt >= config.maxRetries) {
        log("error", "model.request_failed", { status: error.status });
        throw refused && silence ? silence : error;
      }
      if (refused) thinking.isOff = false;
      else if (error.isSilence && !silence) {
        silence = error;
        const isNews =
          !thinking.isOff && config.modelSettings.reasoning !== "none";
        thinking.isOff = true;
        if (isNews)
          request.onWarning?.(
            "The model sent nothing for too long, so it was asked to answer without thinking first.",
          );
      }
      const delayMs = retryDelay(error, attempt);
      log("warn", "model.request_retry", {
        status: error.status,
        delay_ms: delayMs,
      });
      await sleep(delayMs, undefined, { signal }).catch(() => {
        throw new ModelError("Model request cancelled by user.");
      });
    }
  }
}
