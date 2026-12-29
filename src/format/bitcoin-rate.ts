import type { FiatRate } from './amount-sentence.js';

/** A rate read longer ago than this counts as none: an amount then stands alone rather than beside an outdated value. */
export const RATE_TOO_OLD_MS = 3 * 60 * 60 * 1000;

/** How far a rate may lie in the future, because a visitor's clock runs a little behind. Further ahead its age cannot be told, so it is none. */
export const RATE_AHEAD_MS = 5 * 60 * 1000;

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
 * one read more than `RATE_TOO_OLD_MS` before `now`, or one read more than
 * `RATE_AHEAD_MS` after it. Fits `satsWithFiat` and
 * `sentenceWithFiat` as it is.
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
  const countsUntil = readAt + RATE_TOO_OLD_MS;
  return now <= countsUntil && readAt - now <= RATE_AHEAD_MS ? { rate, currency, countsUntil } : null;
}
