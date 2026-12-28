/** Token counts. `inputTokens` leaves out tokens read from or written to the cache. */
export type Usage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** In dollars, from list prices. Not set if no price is known. */
  cost?: number;
  /** Tokens that `cost` leaves out, as the price of their model is not known. */
  unpricedTokens?: number;
};

type Counts = Pick<
  Usage,
  "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens"
>;

export const totalTokens = (usage: Counts): number =>
  usage.inputTokens +
  usage.outputTokens +
  usage.cacheReadTokens +
  usage.cacheWriteTokens;

/** Also right for conversations that were saved before costs were counted. */
export const unpricedTokens = (usage: Usage): number =>
  usage.unpricedTokens ?? (usage.cost === undefined ? totalTokens(usage) : 0);

function combine(
  left: Usage,
  right: Usage,
  operation: (left: number, right: number) => number,
): Usage {
  const counts: Counts = {
    inputTokens: operation(left.inputTokens, right.inputTokens),
    outputTokens: operation(left.outputTokens, right.outputTokens),
    cacheReadTokens: operation(left.cacheReadTokens, right.cacheReadTokens),
    cacheWriteTokens: operation(left.cacheWriteTokens, right.cacheWriteTokens),
  };
  const unpriced = operation(unpricedTokens(left), unpricedTokens(right));
  if (unpriced === totalTokens(counts)) return counts;
  const cost = operation(left.cost ?? 0, right.cost ?? 0);
  return {
    ...counts,
    cost,
    ...(unpriced > 0 && { unpricedTokens: unpriced }),
  };
}

export const noUsage = (): Usage => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
});

export const addUsage = (left: Usage, right: Usage): Usage =>
  combine(left, right, (a, b) => a + b);

export const usageSince = (before: Usage, after: Usage): Usage =>
  combine(after, before, (a, b) => a - b);

const count = (value: number): string => value.toLocaleString("en-US");

/** Two digits that matter below a dollar, as most messages cost far less. */
export function formatCost(dollars: number): string {
  if (dollars >= 1 || dollars <= 0) return `$${dollars.toFixed(2)}`;
  if (dollars < 0.0001) return "less than $0.0001";
  const digits = Math.min(4, Math.max(2, 1 - Math.floor(Math.log10(dollars))));
  return `$${dollars.toFixed(digits).replace(/(\.\d\d\d*?)0+$/, "$1")}`;
}

/** Undefined if nothing is known, or if the model runs for nothing. */
export function costText(usage: Usage): string | undefined {
  if (!usage.cost) return undefined;
  const text = formatCost(usage.cost);
  return unpricedTokens(usage) > 0 ? `at least ${text}` : text;
}

export function formatUsage(usage: Usage): string {
  const input = totalTokens(usage) - usage.outputTokens;
  const cost = costText(usage);
  return `${count(input)} tokens in (${count(usage.cacheReadTokens)} from cache), ${count(usage.outputTokens)} out${cost ? `, ${cost}` : ""}`;
}
