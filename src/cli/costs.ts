import type { DayCosts, SpendingLimit } from "../agent/spending";
import { Spending } from "../agent/spending";
import { PRICES_DATE, priceOf } from "../model/prices";
import type { HarnessConfig } from "../types";
import {
  costText,
  formatCost,
  formatUsage,
  unpricedTokens,
  type Usage,
} from "../usage";

/** Everything that the user paid for, not only this conversation. */
export type AllCosts = DayCosts & { readonly thisMonth: number };

/** With all limits that the settings have for one message. */
export const spendingFor = (config: HarnessConfig, day?: DayCosts): Spending =>
  new Spending(config.maxTurnTokens, {
    turnCost: config.maxTurnCost,
    dayCost: config.maxDayCost,
    day,
  });

/** After these, another round for the same message could not go far. */
export const isSpendingLimit = (reason: string): reason is SpendingLimit =>
  ["max_turn_tokens", "max_turn_cost", "max_day_cost"].includes(reason);

const howToSet = (model: string): string =>
  `Set MODEL_PRICES=${model}=<input>/<output>, in dollars per million tokens.`;

/** Why a limit in dollars does not hold, if it does not. */
export function costLimitProblem(
  config: HarnessConfig,
  day: DayCosts | undefined,
): string | undefined {
  const { maxTurnCost, maxDayCost, fallbacks, judge } = config;
  if (maxTurnCost === undefined && maxDayCost === undefined) return undefined;
  if (maxDayCost !== undefined && !day)
    return "MAX_DAY_COST has no effect: what was spent today could not be read.";
  const unknown = [config, ...fallbacks, ...(judge ? [judge] : [])].find(
    (each) => !priceOf(each),
  );
  return unknown
    ? `The limits in dollars leave out ${unknown.model}, as its price is not known. ${howToSet(unknown.model)}`
    : undefined;
}

/** What /usage shows. */
export function describeCosts(
  usage: Usage,
  config: HarnessConfig,
  all: AllCosts | undefined,
): string {
  const lines = [`This conversation: ${formatUsage(usage)}`];
  if (all) {
    const { maxDayCost } = config;
    const limit =
      maxDayCost === undefined
        ? ""
        : ` of ${formatCost(maxDayCost)} (MAX_DAY_COST)`;
    lines.push(
      `All conversations and tasks: ${formatCost(all.today)}${limit} today, ${formatCost(all.thisMonth)} this month`,
    );
  }
  if (!priceOf(config))
    lines.push(
      `The price of ${config.model} is not known, so its cost is not counted. ${howToSet(config.model)}`,
    );
  else if (costText(usage) && unpricedTokens(usage) > 0)
    lines.push(
      "Some of it came from models without a known price, or from before costs were counted.",
    );
  lines.push(
    `Costs are an estimate from list prices of ${PRICES_DATE}. Your provider's bill is what counts.`,
  );
  return lines.join("\n");
}
