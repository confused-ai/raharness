import { errorMessage } from "../errors";
import { logEvent } from "../logger";
import { containsSecret, HIDDEN_SECRET } from "../secrets";
import type {
  KnowledgeStore,
  ResultInfo,
  StoredResult,
} from "../storage/knowledge-store";
import { basisChecker, shortHash, type Basis, type Repeat } from "./basis";
import { likeness, namesIn } from "./intent";

const MAX_RESULT_CHARS = 200_000;
/** After this long without a sign of life, others may do the work themselves. */
const LEASE_MS = 30_000;
const POLL_MS = 200;
/** An agent can be waiting for its user, who may be away. */
const MAX_WAIT_MS = 10 * 60_000;
/** How many earlier tasks are looked at, and how many of them the model sees. */
const MAX_LOOKED_AT = 200;
const MAX_CANDIDATES = 8;
const MIN_LIKENESS = 0.3;

/** Which of the other tasks has the same objective, if any. */
export type FindSame = (
  task: string,
  others: string[],
) => Promise<number | undefined>;

/** Something that an agent wants to know or have done. */
export type Question = {
  /** The tool or agent that would answer it. */
  source: string;
  /** Where the answer is valid. Empty: everywhere. */
  workspace: string;
  /** What else must be the same, such as the instructions of the agent. */
  conditions?: string;
  /** What is wanted, in words that a person can read. */
  intent: string;
  /** The same for all that want the same. Default: `intent`. */
  key?: string;
  /** How old an answer may be. */
  maxAgeMs: number;
  /** Have it done again, whatever is known. */
  isFresh?: boolean;
  /** Answers with the same one are forgotten together. */
  group?: string;
  /** Looks among tasks in other words. Without it, only the key counts. */
  findSame?: FindSame;
  /** Reads something again, to see whether an answer is still right. */
  repeat?: Repeat;
  /** Whether an answer is worth keeping, and still complete. */
  isUsable?: (result: string) => boolean | Promise<boolean>;
};

export type Outcome = {
  result: string;
  /** What the result depends on. Undefined: it is of no use to others. */
  basis: () => Promise<Basis | undefined>;
  /** If less than the question allows. */
  maxAgeMs?: number;
  /** Files that were written on the way. */
  artifacts?: string[];
};

/** Where an answer comes from that was there already. */
export type Earlier = Pick<StoredResult, "intent" | "artifacts"> & {
  ageMs: number;
  basis: Basis["kind"];
  /** Otherwise the task had the same objective, but was put differently. */
  isExact: boolean;
};

export type Answer = { result: string; earlier?: Earlier };

type Asker = {
  requestId: string;
  signal?: AbortSignal;
  /** Called when someone else is doing the same right now. */
  onWait?: () => void;
};

function keysOf({
  source,
  workspace,
  conditions = "",
  intent,
  key = intent,
}: Question): { family: string; key: string } {
  const family = shortHash(JSON.stringify([source, workspace, conditions]));
  return { family, key: shortHash(JSON.stringify([family, key])) };
}

const answerFrom = (stored: StoredResult, isExact: boolean): Answer => ({
  result: stored.result,
  earlier: {
    ageMs: Date.now() - stored.createdAt,
    intent: stored.intent,
    artifacts: stored.artifacts,
    basis: stored.basis.kind,
    isExact,
  },
});

/**
 * What the agents of a user have found out and done, in all conversations and
 * processes. An answer is only given again while it is recent enough and what
 * it depends on has not changed. Any problem means that the work is done, as if
 * nothing were known.
 */
export class Knowledge {
  /** When the answer was made that `find` had to reject. */
  private readonly rejected = new WeakMap<Question, number>();

  constructor(private readonly store: KnowledgeStore) {}

  /** What is known already. */
  async find(question: Question, asker: Asker): Promise<Answer | undefined> {
    if (question.isFresh) return undefined;
    return this.attempt(asker, async () => {
      const { family, key } = keysOf(question);
      const holds = this.checkerFor(question);
      const exact = this.store.get(key);
      if (exact) {
        if (await holds(exact)) return this.give(exact, true, asker);
        this.rejected.set(question, exact.createdAt);
      }
      const { findSame, intent } = question;
      if (!findSame) return undefined;

      const names = namesIn(intent);
      const similar = this.store
        .familyOf(family, MAX_LOOKED_AT)
        .filter((other) => other.key !== key && namesIn(other.intent) === names)
        .map((other) => ({ other, score: likeness(intent, other.intent) }))
        .filter(({ score }) => score >= MIN_LIKENESS)
        .sort((a, b) => b.score - a.score)
        .slice(0, MAX_CANDIDATES);
      const candidates: StoredResult[] = [];
      for (const { other } of similar)
        if (await holds(other)) candidates.push(other);
      if (candidates.length === 0) return undefined;
      const same = await findSame(
        intent,
        candidates.map((candidate) => candidate.intent),
      );
      const found = same === undefined ? undefined : candidates[same];
      return found && this.give(found, false, asker);
    });
  }

  /**
   * Has the work done and keeps the result for others. If someone else is at it
   * already, waits for their result instead.
   */
  async run(
    question: Question,
    work: () => Promise<Outcome>,
    asker: Asker,
  ): Promise<Answer> {
    const { key } = keysOf(question);
    const owner = crypto.randomUUID();
    await this.takeTurn(key, owner, asker);
    const renewal = setInterval(
      () => void this.attempt(asker, () => this.claim(key, owner)),
      LEASE_MS / 3,
    );
    renewal.unref();
    try {
      const meanwhile = await this.attempt(asker, async () => {
        const stored = question.isFresh ? undefined : this.store.get(key);
        return stored &&
          stored.createdAt !== this.rejected.get(question) &&
          (await this.checkerFor(question)(stored))
          ? this.give(stored, true, asker)
          : undefined;
      });
      if (meanwhile) return meanwhile;
      const startedAt = Date.now();
      const outcome = await work();
      await this.attempt(asker, () => this.keep(question, outcome, startedAt));
      return { result: outcome.result };
    } finally {
      clearInterval(renewal);
      await this.attempt(asker, () => this.store.release(key, owner));
    }
  }

  /** For when something changed that these answers may depend on. */
  async forgetGroup(group: string, asker: Asker): Promise<void> {
    await this.attempt(asker, () => this.store.forgetGroup(group));
  }

  list(workspace: string): ResultInfo[] {
    return this.store.list(workspace);
  }

  clear(): number {
    return this.store.clear();
  }

  close(): void {
    this.store.close();
  }

  /** Whether a stored answer is still right for this question. */
  private checkerFor({
    workspace,
    maxAgeMs,
    repeat,
    isUsable,
  }: Question): (stored: StoredResult) => Promise<boolean> {
    const isUnchanged = basisChecker(workspace, repeat);
    return async (stored) => {
      const age = Date.now() - stored.createdAt;
      return (
        age >= 0 &&
        age <= Math.min(maxAgeMs, stored.maxAgeMs) &&
        (isUsable === undefined || (await isUsable(stored.result))) &&
        (await isUnchanged(stored.basis))
      );
    };
  }

  private give(
    stored: StoredResult,
    isExact: boolean,
    { requestId }: Asker,
  ): Answer {
    this.store.used(stored.key);
    const answer = answerFrom(stored, isExact);
    logEvent("info", "knowledge.reused", requestId, {
      source: stored.source,
      age_ms: answer.earlier?.ageMs,
      exact: isExact,
    });
    return answer;
  }

  private async keep(
    question: Question,
    { result, basis, maxAgeMs, artifacts = [] }: Outcome,
    startedAt: number,
  ): Promise<void> {
    const { source, workspace, intent, isUsable, group } = question;
    const { family, key } = keysOf(question);
    const isKept =
      result.length <= MAX_RESULT_CHARS &&
      !containsSecret(`${intent}\n${result}`) &&
      // Most tools have hidden it by now.
      !result.includes(HIDDEN_SECRET) &&
      (isUsable === undefined || (await isUsable(result)));
    const dependsOn = isKept ? await basis() : undefined;
    // What was known before is no longer the latest.
    if (!dependsOn) return this.store.forget(key);
    this.store.save({
      key,
      family,
      source,
      workspace,
      intent,
      result,
      basis: dependsOn,
      artifacts,
      createdAt: startedAt,
      maxAgeMs: Math.min(maxAgeMs ?? Infinity, question.maxAgeMs),
      group,
    });
  }

  private claim(key: string, owner: string): boolean {
    return this.store.claim(key, owner, LEASE_MS);
  }

  /** Waits until nobody else is doing the same. */
  private async takeTurn(
    key: string,
    owner: string,
    asker: Asker,
  ): Promise<void> {
    const { signal, onWait } = asker;
    const until = Date.now() + MAX_WAIT_MS;
    let isWaiting = false;
    while (
      (await this.attempt(asker, () => this.claim(key, owner))) === false &&
      Date.now() < until
    ) {
      if (!isWaiting) onWait?.();
      isWaiting = true;
      await Bun.sleep(POLL_MS);
      if (signal?.aborted) throw new Error("Cancelled by user.");
    }
  }

  private async attempt<T>(
    { requestId }: Asker,
    action: () => T | Promise<T>,
  ): Promise<T | undefined> {
    try {
      return await action();
    } catch (error) {
      logEvent("warn", "knowledge.failed", requestId, {
        error: errorMessage(error),
      });
      return undefined;
    }
  }
}
