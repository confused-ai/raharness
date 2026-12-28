import type { HarnessConfig } from "../types";
import { totalTokens, type Usage } from "../usage";
import prices from "./prices.json";

/** Dollars per million tokens. */
export type Price = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
};
type Amounts = readonly [
  input: number,
  output: number,
  cacheRead: number | null,
  cacheWrite: number | null,
];
/** Then what longer requests cost: from more than so many tokens on. */
type Tier = readonly [above: number, ...Amounts];
export type PriceRow = [...Amounts, ...Tier[]];
/** Written by scripts/update-prices.ts. */
export type PriceList = {
  date: string;
  models: Record<string, Record<string, PriceRow>>;
};

const LIST = prices as unknown as PriceList;
export const PRICES_DATE = LIST.date;

const MILLION = 1_000_000;

/** Without a price of their own, tokens of the cache count like any others. */
const asPrice = ([input, output, cacheRead, cacheWrite]: Amounts): Price => ({
  input,
  output,
  cacheRead: cacheRead ?? input,
  cacheWrite: cacheWrite ?? input,
});

/**
 * Reads MODEL_PRICES: `<model>=<input>/<output>`, in dollars per million tokens,
 * and if they differ `/<read from cache>/<written to cache>`.
 */
export function parsePrices(text: string | undefined): Map<string, Price> {
  const known = new Map<string, Price>();
  for (const entry of text?.split(",") ?? []) {
    if (!entry.trim()) continue;
    const at = entry.lastIndexOf("=");
    const model = entry.slice(0, Math.max(at, 0)).trim();
    const parts = entry.slice(at + 1).split("/");
    const numbers = parts.map((part) => (part.trim() ? Number(part) : NaN));
    const isValid =
      model !== "" &&
      [2, 3, 4].includes(numbers.length) &&
      numbers.every((number) => Number.isFinite(number) && number >= 0);
    if (!isValid)
      throw new Error(
        `MODEL_PRICES cannot be read at '${entry.trim()}'. Write <model>=<input>/<output> in dollars per million tokens, separated by commas.`,
      );
    const [input, output, cacheRead = null, cacheWrite = null] = numbers;
    known.set(model, asPrice([input, output, cacheRead, cacheWrite]));
  }
  return known;
}

/** The same model under a name without its date or version of the interface. */
const shortened = (model: string): string =>
  model
    .replace(/-v\d+(:\d+)?$/, "")
    .replace(/[-@](\d{8}|\d{4}-\d{2}-\d{2}|latest|default)$/, "");

function rowOf(provider: string, model: string): PriceRow | undefined {
  const models = LIST.models[provider];
  if (!models) return undefined;
  for (const name of [model, shortened(model)])
    if (Object.hasOwn(models, name)) return models[name];
  return undefined;
}

type Priced = Pick<HarnessConfig, "provider" | "model" | "prices" | "headers">;

/** What the model costs for a request of this size. Undefined if nobody told. */
export function priceOf(
  { provider, model, prices, headers }: Priced,
  sentTokens = 0,
): Price | undefined {
  const own = prices.get(model) ?? prices.get(`${provider}:${model}`);
  if (own) return own;
  // They run on the user's computer, except for those that Ollama hosts.
  if (provider === "lmstudio" || provider === "ollama")
    return /[-:]cloud$/.test(model) ? undefined : asPrice([0, 0, 0, 0]);
  // The gateway names models like the service that it gets them from.
  const behind = headers["x-model-provider"];
  const row =
    (behind ? rowOf(behind, model) : undefined) ?? rowOf(provider, model);
  if (!row) return undefined;
  const [input, output, cacheRead, cacheWrite, ...tiers] = row;
  const tier = tiers.findLast(([above]) => sentTokens > above);
  if (!tier) return asPrice([input, output, cacheRead, cacheWrite]);
  const [, ...amounts] = tier;
  return asPrice(amounts);
}

/** Adds what one request has cost, if the price of the model is known. */
export function withCost(usage: Usage, config: Priced): Usage {
  const price = priceOf(config, totalTokens(usage) - usage.outputTokens);
  if (!price) return usage;
  const cost =
    (usage.inputTokens * price.input +
      usage.outputTokens * price.output +
      usage.cacheReadTokens * price.cacheRead +
      usage.cacheWriteTokens * price.cacheWrite) /
    MILLION;
  return { ...usage, cost };
}
