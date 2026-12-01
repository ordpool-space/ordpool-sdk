/**
 * One resend of a wallet request that was refused faster than a person can
 * react.
 *
 * Wizz 2.13.4 sometimes opens its approval window for the second of two
 * back-to-back sign requests, closes that window before it loads, and reports
 * "User rejected the request." without anyone having seen a popup. Observed
 * on the SDK's wallet lane: the refusal came 49 ms (run 46294749373) and
 * 58 ms (run 46607983591) after the request was sent. A popup that a person
 * (or the lane's automated click) actually answers stays open for 1.7 to
 * 2.2 s in the green runs 46594802438, 46598240061 and 46599502488.
 *
 * A refusal sooner than `FAST_REJECTION_MS` is therefore not a decision, and
 * the same request is sent again exactly once. A second refusal, fast or
 * slow, goes to the caller unchanged.
 */

/**
 * The longest time after a request at which a refusal still counts as no
 * decision. It sits about 8 times above the slowest spurious refusal seen
 * (58 ms) and well below the shortest answered popup (1.7 s), and no person
 * reads a popup and clicks reject within half a second.
 */
export const FAST_REJECTION_MS = 500;

export interface FastRejectionRetryOptions {
  /** A wallet name for the log line. */
  walletName: string;
  /** Milliseconds since an arbitrary origin; `Date.now` unless a test passes a clock. */
  now?: () => number;
  /** Where the resend is reported; `console.warn` unless a test passes a sink. */
  log?: (line: string) => void;
}

/**
 * Calls `request`; if it rejects within `FAST_REJECTION_MS`, logs one line
 * and calls `request` once more, returning that second outcome as is.
 */
export async function retryFastRejectionOnce<T>(
  request: () => Promise<T>,
  options: FastRejectionRetryOptions,
): Promise<T> {
  const now = options.now ?? Date.now;
  const log = options.log ?? ((line: string) => console.warn(line));
  const sentAt = now();
  try {
    return await request();
  } catch (err) {
    const elapsedMs = now() - sentAt;
    if (elapsedMs >= FAST_REJECTION_MS) {
      throw err;
    }
    log(
      `[${options.walletName}] request refused after ${elapsedMs} ms, faster than a person can react ` +
        `(limit ${FAST_REJECTION_MS} ms); sending it once more`,
    );
    return request();
  }
}
