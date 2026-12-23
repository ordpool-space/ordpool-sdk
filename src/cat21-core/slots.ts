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

/**
 * The places every coin check of the SDK takes before it asks an index:
 * `UtxoContentScanner` and `classifyOutpoint`, so also every `ContentScanPort`
 * built on one of them, however many ports a page creates.
 * Whoever checks a list of coins keeps at most five of them in this queue
 * (`coinByCoin`, `autoScan`), so a single check, as at the click, waits behind a
 * handful and never behind a whole list.
 */
export const coinChecks = new Slots(COIN_CHECKS_AT_ONCE);

/** The places for reading the single cats on a coin. A check holds its coin's place meanwhile, so these are places of their own. */
export const catReads = new Slots(COIN_CHECKS_AT_ONCE);
