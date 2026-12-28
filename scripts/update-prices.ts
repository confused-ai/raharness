import { join } from "node:path";
import type { ProviderName } from "../src/model/providers";
import type { PriceList, PriceRow } from "../src/model/prices";

/**
 * Writes src/model/prices.json from models.dev, an open list of what models
 * cost: `bun run prices`. With a file as its argument it reads that instead. The
 * harness itself never asks for prices, it only knows this list.
 */
const SOURCE = "https://models.dev/api.json";
const TARGET = join(import.meta.dir, "..", "src", "model", "prices.json");

/** Under which names models.dev has our providers. */
const SOURCES: Partial<Record<ProviderName, string[]>> = {
  anthropic: ["anthropic"],
  openai: ["openai"],
  azure: ["azure"],
  google: ["google"],
  vertex: ["google-vertex", "google-vertex-anthropic"],
  bedrock: ["amazon-bedrock"],
  mistral: ["mistral"],
  xai: ["xai"],
  groq: ["groq"],
  deepseek: ["deepseek"],
  vercel: ["vercel"],
  opencode: ["opencode"],
  "opencode-go": ["opencode-go"],
  openrouter: ["openrouter"],
  together: ["togetherai"],
  fireworks: ["fireworks-ai"],
  cerebras: ["cerebras"],
};

type Cost = {
  input?: number;
  output?: number;
  cache_read?: number;
  cache_write?: number;
  tiers?: (Cost & { tier?: { type?: string; size?: number } })[];
};
type Source = Record<
  string,
  { models?: Record<string, { cost?: Cost }> } | undefined
>;

const amounts = (cost: Cost) =>
  [
    cost.input ?? 0,
    cost.output ?? 0,
    cost.cache_read ?? null,
    cost.cache_write ?? null,
  ] as const;

function rowFor(id: string, cost: Cost | undefined): PriceRow | undefined {
  if (cost?.input === undefined || cost.output === undefined) return undefined;
  // Mostly means that nobody has entered the price.
  if (cost.input + cost.output === 0 && !id.endsWith(":free")) return undefined;
  const tiers = (cost.tiers ?? []).flatMap((each) =>
    each.tier?.type === "context" && each.tier.size
      ? [[each.tier.size, ...amounts(each)] as const]
      : [],
  );
  return [...amounts(cost), ...tiers.sort(([a], [b]) => a - b)];
}

const file = process.argv[2];
const source: Source = file
  ? await Bun.file(file).json()
  : await fetch(SOURCE).then((response) => {
      if (!response.ok) throw new Error(`${SOURCE}: ${response.status}`);
      return response.json() as Promise<Source>;
    });

const list: PriceList = {
  date: new Date().toISOString().slice(0, 10),
  models: {},
};
for (const [provider, names] of Object.entries(SOURCES)) {
  const rows = names
    .flatMap((name) => Object.entries(source[name]?.models ?? {}))
    .flatMap(([id, { cost }]) => {
      const row = rowFor(id, cost);
      return row ? [[id, row] as const] : [];
    });
  if (rows.length === 0) throw new Error(`No prices found for ${provider}.`);
  list.models[provider] = Object.fromEntries(
    rows.sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

// One line for each model, so that a change of a price is easy to see.
const providers = Object.entries(list.models).map(
  ([provider, models]) =>
    `    ${JSON.stringify(provider)}: {\n${Object.entries(models)
      .map(([id, row]) => `      ${JSON.stringify(id)}: ${JSON.stringify(row)}`)
      .join(",\n")}\n    }`,
);
await Bun.write(
  TARGET,
  `{\n  "date": ${JSON.stringify(list.date)},\n  "models": {\n${providers.join(",\n")}\n  }\n}\n`,
);
console.log(
  `Wrote the prices of ${Object.values(list.models).reduce((sum, models) => sum + Object.keys(models).length, 0)} models to ${TARGET}.`,
);
