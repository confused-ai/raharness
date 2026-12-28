import { addUsage, formatCost, noUsage, totalTokens } from "../usage";
import type { Usage } from "../usage";

/** From here on, only a last report is worth its tokens. */
const ALMOST_ALL = 0.9;

export type SpendingLimit =
  "max_turn_tokens" | "max_turn_cost" | "max_day_cost";

/** What all messages, tasks and processes of this user have cost today. */
export type DayCosts = {
  add(usage: Usage): void;
  /** In dollars. */
  readonly today: number;
};

type CostLimits = {
  /** In dollars, for one message. */
  turnCost?: number;
  /** In dollars, for everything of one day. */
  dayCost?: number;
  day?: DayCosts;
};

/** What one user message costs, counted over all agents that work on it. */
export class Spending {
  total: Usage = noUsage();

  constructor(
    private readonly limit: number,
    private readonly costs: CostLimits = {},
  ) {}

  add(usage: Usage): void {
    this.total = addUsage(this.total, usage);
    this.costs.day?.add(usage);
  }

  /** The limit because of which the work should come to an end. */
  get nearlyUsedUp(): SpendingLimit | undefined {
    const { turnCost = Infinity } = this.costs;
    if (totalTokens(this.total) >= this.limit * ALMOST_ALL)
      return "max_turn_tokens";
    if ((this.total.cost ?? 0) >= turnCost * ALMOST_ALL) return "max_turn_cost";
    return this.isDayUsedUp ? "max_day_cost" : undefined;
  }

  /** Call before each request. Throws when there is nothing left to spend. */
  check(): void {
    const { turnCost, dayCost } = this.costs;
    if (totalTokens(this.total) >= this.limit)
      throw new Error(
        `Reached MAX_TURN_TOKENS (${this.limit.toLocaleString("en-US")} tokens for one message). Send another message to continue.`,
      );
    if (turnCost !== undefined && (this.total.cost ?? 0) >= turnCost)
      throw new Error(
        `Reached MAX_TURN_COST (${formatCost(turnCost)} for one message). Send another message to continue.`,
      );
    if (dayCost !== undefined && this.isDayUsedUp)
      throw new Error(
        `Reached MAX_DAY_COST (${formatCost(dayCost)} a day, over all conversations and scheduled tasks). It starts again at midnight. To go on now, raise it with /settings max_day_cost.`,
      );
  }

  private get isDayUsedUp(): boolean {
    const { dayCost, day } = this.costs;
    return dayCost !== undefined && day !== undefined && day.today >= dayCost;
  }
}
