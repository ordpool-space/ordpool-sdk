import { NoAnswerError } from './request-limit.js';

/** How many coins are checked at the same time, over everything on the page that checks coins. */
export const COIN_CHECKS_AT_ONCE = 5;

/**
 * Lets at most `max` pieces of work run at once; the rest wait in the order
 * they came. Work that is cancelled while it waits never starts. A place is
 * free again as soon as its work ends, however it ends, so work must have a
 * time limit of its own (`withinReadLimit`).
 *
 * Work that holds a place never waits for another place of the same `Slots`:
 * with every place held that way, none would ever become free.
 */
export class Slots {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly max: number) {}

  /** Calls `start` as soon as there is a place, at once when one is free. The answer gives the place back, or leaves the queue. */
  take(start: () => void): () => void {
    let state: 'waiting' | 'running' | 'left' = 'waiting';
    const begin = () => {
      this.running++;
      state = 'running';
      start();
    };
    if (this.running < this.max) begin();
    else this.waiting.push(begin);
    return () => {
      const was = state;
      state = 'left';
      if (was === 'waiting') this.waiting.splice(this.waiting.indexOf(begin), 1);
      if (was === 'running') {
        this.running--;
        this.waiting.shift()?.();
      }
    };
  }

  /** `work`, called once there is a place. `signal` ends the waiting with its reason; work that already runs ends by its own means. */
  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    let leave = () => {};
    let stopWaiting = () => {};
    try {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        stopWaiting = () => reject(signal?.reason);
        signal?.addEventListener('abort', stopWaiting);
        leave = this.take(resolve);
      });
      signal?.removeEventListener('abort', stopWaiting);
      return await work();
    } finally {
      signal?.removeEventListener('abort', stopWaiting);
      leave();
    }
  }
}

/** `work` for every item, at most `COIN_CHECKS_AT_ONCE` at once, the answers in the order of the items. */
export function coinByCoin<I, T>(items: ReadonlyArray<I>, work: (item: I) => Promise<T>): Promise<T[]> {
  const slots = new Slots(COIN_CHECKS_AT_ONCE);
  return Promise.all(items.map((item) => slots.run(() => work(item))));
}

/** After a check without an answer, how long the next ones have to show that the index still answers. */
export const LAST_TRY_MS = 10_000;

/**
 * `check` for every coin of a list, a few at a time, each answer or failure in
 * the order of the list. A silent index is waited for once and not once per
 * group: when a check ends with `NoAnswerError` and none was answered since it
 * started, either the index is silent or only these coins hang. So the next
 * ones take their places, and when none of them is answered within
 * `LAST_TRY_MS`, the whole rest fails with `NoAnswerError`, the ones not asked
 * about too. A refusal or a failed connection is an answer.
 *
 * Nothing is remembered: the next call asks about every coin again. Whoever
 * calls it reads a failure as "not checked", never as clean.
 */
export function checkCoins<I, T>(items: ReadonlyArray<I>, check: (item: I) => Promise<T>): Promise<Array<PromiseSettledResult<T>>> {
  return new Promise((done) => {
    const results: Array<PromiseSettledResult<T>> = new Array(items.length);
    let next = 0;
    let settled = 0;
    let answered = 0;
    let lastTry: ReturnType<typeof setTimeout> | null = null;
    let isOver = false;

    const finish = () => {
      isOver = true;
      if (lastTry !== null) clearTimeout(lastTry);
      const reason = new NoAnswerError('the index gave no answer about the coins before this one');
      done(Array.from(results, (result) => result ?? { status: 'rejected', reason }));
    };
    const start = () => {
      if (next >= items.length) return;
      const index = next++;
      const before = answered;
      const settle = (result: PromiseSettledResult<T>) => {
        if (isOver) return;
        results[index] = result;
        settled++;
        const isSilent = result.status === 'rejected' && result.reason instanceof NoAnswerError;
        if (!isSilent) {
          answered++;
          if (lastTry !== null) clearTimeout(lastTry);
          lastTry = null;
        }
        if (settled === items.length) return finish();
        if (isSilent && answered === before) lastTry ??= setTimeout(finish, LAST_TRY_MS);
        start();
      };
      // Called inside a promise, so a check that throws at once is a failure like any other.
      void new Promise<T>((resolve) => resolve(check(items[index]))).then(
        (value) => settle({ status: 'fulfilled', value }),
        (reason: unknown) => settle({ status: 'rejected', reason }),
      );
    };

    if (items.length === 0) return finish();
    for (let i = 0; i < COIN_CHECKS_AT_ONCE; i++) start();
  });
}

/**
 * The places every coin check of the SDK takes before it asks an index:
 * `UtxoContentScanner` and `classifyOutpoint`, so also every `ContentScanPort`
 * built on one of them, however many ports a page creates.
 * Whoever checks a list of coins keeps at most five of them in this queue
 * (`checkCoins`, `coinByCoin`), so a single check, as at the click, waits behind a
 * handful and never behind a whole list.
 */
export const coinChecks = new Slots(COIN_CHECKS_AT_ONCE);

/** How many of those places the checks nobody waits for (`autoScan`) hold at most, over every scanner. */
export const BACKGROUND_CHECKS_AT_ONCE = 3;

/**
 * Taken before a place in `coinChecks` by a check in the background, so the
 * rest of the five places stays free for the coin a person picked or clicked,
 * also while an index is silent and every check runs to its time limit.
 */
export const backgroundChecks = new Slots(BACKGROUND_CHECKS_AT_ONCE);

/** After a silent index ended a scan in the background, how long no new one starts unless a check is answered. */
export const BACKGROUND_PAUSE_MS = 60_000;

/** The places for reading the single cats on a coin. A check holds its coin's place meanwhile, so these are places of their own. */
export const catReads = new Slots(COIN_CHECKS_AT_ONCE);
