import { APICallError, StreamProviderError } from "ai";
import { errorCode, errorMessage } from "../errors";

const MAX_ERROR_BODY_CHARS = 4_000;
const MAX_RETRY_DELAY_MS = 10_000;

// Bun reports network failures as plain Errors that carry one of these codes.
const TRANSIENT_NETWORK_CODES = new Set([
  "ConnectionClosed",
  "ConnectionRefused",
  "ConnectionReset",
  "ECONNREFUSED",
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
]);
const TRANSIENT_STREAM_ERRORS = new Set([
  "api_error",
  "overloaded_error",
  "rate_limit_error",
  "timeout_error",
]);

/** How providers and local servers say that a request does not fit the window. */
const TOO_LONG =
  /(prompt|input|request|messages?) (is|are) too (long|large)|context[ _](length|window|size|limit)|maximum (context|prompt) length|too many tokens|reduce the length|token count .* exceeds|must be <= \d+|exceed_context_size/i;
/** The window, where such a message names it. */
const NAMED_WINDOW = [
  /maximum (?:context|prompt) length (?:is|of) ([\d,]+)/i,
  /([\d,]+) maximum context length/i,
  /context length of only ([\d,]+)/i,
  /tokens? > ([\d,]+)/i,
  /exceed context limit: .*> ([\d,]+)/i,
  /tokens allowed \(([\d,]+)\)/i,
  /"?n_ctx"?\s*[:=]\s*(\d+)/i,
  /context (?:size|window) \(?(?:of )?([\d,]+)/i,
  /limit is ([\d,]+)/i,
  /must be <= (\d+)/i,
];
/** Smaller numbers are something else, such as the size of the output. */
const MIN_WINDOW = 1_000;

function namedWindow(message: string): number | undefined {
  for (const pattern of NAMED_WINDOW) {
    const tokens = Number(pattern.exec(message)?.[1]?.replaceAll(",", ""));
    if (tokens >= MIN_WINDOW) return tokens;
  }
  return undefined;
}

/** Not for failures that go away by themselves: those can mention limits too. */
function overflowOf(
  message: string,
  status: number | undefined,
): { isTooLong: boolean; contextTokens?: number } {
  const canBe = status === undefined || (status >= 400 && status < 500);
  if (!canBe || status === 429) return { isTooLong: false };
  if (!TOO_LONG.test(message)) return { isTooLong: status === 413 };
  return { isTooLong: true, contextTokens: namedWindow(message) };
}

/** How gateways say that the model behind them sent nothing for too long. */
const SILENT = /idle timeout|no data received/i;

/** How providers answer to something that a model does not support. */
const REFUSED = new Set([400, 404, 415, 422]);

/** A failed model request, explained for the user. */
export class ModelError extends Error {
  readonly transient: boolean;
  readonly status: number | undefined;
  /** How long the provider asked to wait before the next try. */
  readonly retryAfterMs: number | undefined;
  /** The request does not fit the model's context window. */
  readonly isTooLong: boolean;
  /** The window, if the provider named it. */
  readonly contextTokens: number | undefined;
  /** Nothing came for too long, as when a model thinks without showing it. */
  readonly isSilence: boolean;

  constructor(
    message: string,
    details: {
      transient?: boolean;
      status?: number;
      retryAfterMs?: number;
      isTooLong?: boolean;
      contextTokens?: number;
      isSilence?: boolean;
      cause?: unknown;
    } = {},
  ) {
    super(message, { cause: details.cause });
    this.name = "ModelError";
    this.transient = details.transient ?? false;
    this.status = details.status;
    this.retryAfterMs = details.retryAfterMs;
    this.isTooLong = details.isTooLong ?? false;
    this.contextTokens = details.contextTokens;
    this.isSilence = details.isSilence ?? false;
  }

  /** Whether the reason may be a setting that the model does not have. */
  get mayRefuseSettings(): boolean {
    return !this.isTooLong && REFUSED.has(this.status ?? 0);
  }

  /** Whether the reason may be a file, such as an image, that it cannot read. */
  get mayRefuseFiles(): boolean {
    return (
      this.mayRefuseSettings ||
      (!this.isTooLong && /not support/i.test(this.message))
    );
  }
}

/** Reads a retry-after header: a number of seconds, or a date. */
function parseRetryAfter(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds)
    ? seconds * 1_000
    : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(ms, 0) : undefined;
}

function isNetworkFailure(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause)
    if (TRANSIENT_NETWORK_CODES.has(errorCode(current) ?? "")) return true;
  return false;
}

export function toModelError(error: unknown): ModelError {
  if (error instanceof ModelError) return error;
  if (StreamProviderError.isInstance(error)) {
    const type = error.type ?? String(error.code ?? "unknown_error");
    return new ModelError(
      `Model API stream failed (${type}): ${error.message}`,
      {
        transient: error.isRetryable || TRANSIENT_STREAM_ERRORS.has(type),
        status: error.statusCode,
        isSilence: SILENT.test(error.message),
        ...overflowOf(`${type} ${error.message}`, error.statusCode),
        cause: error,
      },
    );
  }
  if (APICallError.isInstance(error) && error.statusCode !== undefined) {
    const { statusCode: status } = error;
    const body = (error.responseBody?.trim() || error.message).slice(
      0,
      MAX_ERROR_BODY_CHARS,
    );
    return new ModelError(`Model API request failed (${status}): ${body}`, {
      transient: status === 429 || status >= 500,
      status,
      isSilence: status >= 500 && SILENT.test(body),
      retryAfterMs: parseRetryAfter(error.responseHeaders?.["retry-after"]),
      ...overflowOf(body, status),
      cause: error,
    });
  }
  return new ModelError(errorMessage(error), {
    transient: isNetworkFailure(error),
    cause: error,
  });
}

/** What the provider asked for, or a delay that doubles with each attempt. */
export function retryDelay(error: ModelError, attempt: number): number {
  return error.retryAfterMs !== undefined
    ? Math.min(error.retryAfterMs, MAX_RETRY_DELAY_MS)
    : Math.min(500 * 2 ** attempt, 8_000) + Math.floor(Math.random() * 250);
}
