/**
 * Reconnect timing for a long-lived connection to a family backend
 * (`wss://api.ordpool.space`). After an outage or a deploy every client comes
 * back at once; a fixed short delay makes them come back together, and the
 * backend closes with 1013 above its per-IP connection limit. Delays grow
 * exponentially with jitter up to a minute.
 */

/** First reconnect delay; it doubles per failed attempt. */
export const RECONNECT_BASE_MS = 2_000;
/** Longest reconnect delay. */
export const RECONNECT_MAX_MS = 60_000;

/**
 * Delay before reconnect number `attempt` (0 for the first): half the capped
 * exponential delay fixed, the other half random ("equal jitter"), so no two
 * clients wait the same and none waits less than half.
 */
export function reconnectDelayMs(attempt: number, random: () => number = Math.random): number {
  const cap = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.max(0, attempt));
  return Math.round(cap / 2 + random() * (cap / 2));
}
