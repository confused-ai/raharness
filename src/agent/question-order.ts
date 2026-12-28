export type Place = {
  /** Resolves once no earlier call can ask any more. */
  turn: Promise<unknown>;
  /** Lets the next one ask. To be called in any case. */
  pass: () => void;
};

/**
 * Lets calls that run side by side ask the user in the order in which they
 * started. Otherwise the one whose check is done first asks first, and an
 * answer that was typed ahead is given to the wrong question.
 */
export class QuestionOrder {
  private last: Promise<unknown> = Promise.resolve();

  join(): Place {
    const turn = this.last;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.last = Promise.all([turn, promise]);
    return { turn, pass: resolve };
  }
}
