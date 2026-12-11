/**
 * Reading the answer of a family backend's `POST /api/tx` (the endpoint a
 * consumer wires `broadcastViaMempool` to). The SDK names no URL; the caller
 * fetches and hands over the standard `Response`.
 *
 * The ordpool backend's electrs proxy (`backend/src/electrs-proxy-middleware.ts`)
 * answers `503` with `Retry-After: <s>` and the body `busy, retry shortly`
 * when the broadcast class has no free slot, before anything is forwarded:
 * the node never saw the transaction and sending it again is safe. Any other
 * `503` (one passed through from electrs, an edge error page) comes after or
 * outside that point, so whether the node saw the transaction is unknown and
 * it stays a plain error.
 */

/** The body the backend sends with its no-free-slot `503`. */
export const BROADCAST_BUSY_BODY = 'busy, retry shortly';

/**
 * The first two sentences of every `BroadcastNotSentError`. `describeTxFailure`
 * reads them as `broadcast-busy`, so the error keeps its kind when only its
 * text travels on (an orchestrator's `errorMessage`).
 */
export const BROADCAST_NOT_SENT_LEAD = 'The network is busy and did not take the transaction. Nothing was sent.';

/** A txid as electrs returns it: 64 hex characters. */
const TXID = /^[0-9a-f]{64}$/i;

/**
 * The node never received the transaction because the API was busy. Sending
 * it again after `retryAfterSeconds` is safe. The SDK never resends on its
 * own; the caller decides, so nothing goes out twice behind anyone's back.
 */
export class BroadcastNotSentError extends Error {
  /** From `Retry-After` in delta-seconds; `null` when absent or not a whole number of seconds. */
  readonly retryAfterSeconds: number | null;

  constructor(retryAfterSeconds: number | null) {
    super(
      `${BROADCAST_NOT_SENT_LEAD} ${retryAfterSeconds === null
        ? 'Try again shortly.'
        : `Try again in ${retryAfterSeconds} second${retryAfterSeconds === 1 ? '' : 's'}.`}`,
    );
    this.name = 'BroadcastNotSentError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** `Retry-After` as delta-seconds; an HTTP-date or anything else is `null`. */
function retryAfterSecondsOf(header: string | null): number | null {
  const value = header?.trim() ?? '';
  return /^\d+$/.test(value) ? Number(value) : null;
}

/**
 * The txid of a successful `POST /tx` answer.
 *
 * - 2xx with a 64-hex body: that txid (trimmed).
 * - The backend's busy `503`: throws `BroadcastNotSentError`.
 * - Anything else, including a 2xx whose body is not a txid (a single-page
 *   app answering an unknown route with 200): throws an `Error` naming the
 *   status and the body. The node's reject reason is in that body, so
 *   `describeTxFailure` still reads it.
 */
export async function txidFromBroadcastResponse(response: Response): Promise<string> {
  const body = (await response.text()).trim();
  if (response.status === 503 && body === BROADCAST_BUSY_BODY) {
    throw new BroadcastNotSentError(retryAfterSecondsOf(response.headers.get('Retry-After')));
  }
  if (!response.ok) {
    throw new Error(`broadcast HTTP ${response.status}: ${body || '(empty body)'}`);
  }
  if (!TXID.test(body)) {
    throw new Error(`broadcast HTTP ${response.status} without a txid: ${body.slice(0, 200) || '(empty body)'}`);
  }
  return body;
}
