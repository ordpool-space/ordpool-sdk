import type { FiatRate } from './amount-sentence.js';

/** A rate read longer ago than this counts as none: an amount then stands alone rather than beside an outdated value. */
export const RATE_TOO_OLD_MS = 3 * 60 * 60 * 1000;

/** A rate that still counts. */
export interface CurrentRate extends FiatRate {
  /** The last moment it does, in unix milliseconds like `Date.now()` (the `time` of the answer is in seconds). */
  countsUntil: number;
}

const positive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

/**
 * What one BTC is worth in `currency`, from the answer of our backend's
 * `/api/v1/prices` or of mempool's websocket feed: `{ time, USD, EUR, … }`,
 * `time` in unix seconds.
 *
 * Null whenever there is no rate to trust: no answer, no price in this currency
 * (the backend says -1 until it has read one), no `time` to tell its age by,
 * or one read more than `RATE_TOO_OLD_MS` before `now`. A `time` ahead of `now`
 * is a visitor's clock running behind, not an old rate, so it counts up to the
 * same distance; beyond it `time` makes no sense (milliseconds, for example).
 * Fits `satsWithFiat` and `sentenceWithFiat` as it is.
 *
 * An open page calls it again with the time of then, or takes the rate away
 * once `countsUntil` has passed. When to ask the server again is up to the app.
 *
 * @param now The current time in unix milliseconds, `Date.now()`.
 */
export function currentRate(prices: unknown, currency: string, now: number): CurrentRate | null {
  const { time, [currency]: rate } = (prices ?? {}) as Record<string, unknown>;
  if (!positive(rate) || !positive(time)) return null;
  const readAt = time * 1000;
  return Math.abs(now - readAt) <= RATE_TOO_OLD_MS ? { rate, currency, countsUntil: readAt + RATE_TOO_OLD_MS } : null;
}
