import { errorMessage } from '../wallet/wallet-error.js';

/**
 * Reading the answer of a family backend's `POST /api/tx` (the endpoint a
 * consumer wires `broadcastViaMempool` to). The SDK names no URL; the caller
 * fetches and hands over the standard `Response`.
 *
 * The ordpool backend's electrs proxy (`backend/src/electrs-proxy-middleware.ts`)
 * answers `503` with `Retry-After: <s>` and the body `busy, retry shortly`
 * when the broadcast class has no free slot, before anything is forwarded:
 * the node never saw the transaction and sending it again is safe.
 *
 * A `4xx` is a refusal (electrs answers a rejected transaction with `400` and
 * the node's reason; an edge refuses before the origin): nothing went out.
 * Every other failed answer (a `5xx` passed through from electrs or an edge
 * error page, a `2xx` without a txid) may come after the node took the
 * transaction. A person who simply tries again rebuilds it, coin selection may
 * pick other coins, and a second mint or transfer goes out; so that answer
 * says the transaction may have been sent and to check first.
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

/**
 * The first two sentences of every `BroadcastOutcomeUnknownError`.
 * `describeTxFailure` reads them as `broadcast-outcome-unknown`.
 */
export const BROADCAST_OUTCOME_UNKNOWN_LEAD = 'The transaction may have been sent. Check your wallet activity before you try again.';

/** A signed transaction as it goes on the wire, with its txid. */
export interface SignedTxHex {
  txid: string;
  hex: string;
}

/**
 * What a transaction moves out of the payer's address, read from the signed
 * transaction: `feeSats` is the inputs minus the outputs, `amountSats` the
 * outputs that do not return to the payer's address as change.
 */
export interface BroadcastSpend {
  feeSats: number;
  amountSats: number;
}

/**
 * The answer does not show whether the node took the transaction. Sending it
 * again without checking can put a second transaction on the network.
 */
export class BroadcastOutcomeUnknownError extends Error {
  /** The raw answer: `broadcast HTTP <status>: <body>` or `... without a txid: <body>`. */
  readonly detail: string;

  /**
   * What the transaction spends if it went out, so a caller can count it
   * against a spending limit as if it had. Set by the mint and transfer cores,
   * which know the transaction; `null` where the error comes from a broadcast
   * function alone, or when an input's value is unknown (nothing is estimated).
   */
  readonly spend: BroadcastSpend | null;

  /**
   * The transaction that may have gone out, set by the cores that signed it.
   * Sending the same signed hex again is safe: the node either takes it or
   * answers that it already has it, so a UI can offer it to copy and resend.
   */
  readonly signedTx: SignedTxHex | null;

  constructor(
    detail: string,
    options: { spend?: BroadcastSpend | null; signedTx?: SignedTxHex | null; cause?: unknown } = {},
  ) {
    super(`${BROADCAST_OUTCOME_UNKNOWN_LEAD} (${detail})`, { cause: options.cause });
    this.name = 'BroadcastOutcomeUnknownError';
    this.detail = detail;
    this.spend = options.spend ?? null;
    this.signedTx = options.signedTx ?? null;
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
 * - The backend's busy `503`: throws `BroadcastNotSentError` (not sent).
 * - A `4xx`: throws an `Error` naming the status and the body (not sent). The
 *   node's reject reason is in that body, so `describeTxFailure` reads it.
 * - Anything else, including a 2xx whose body is not a txid (a single-page app
 *   answering an unknown route with 200) or whose body breaks off while it is
 *   read: throws `BroadcastOutcomeUnknownError`.
 */
export async function txidFromBroadcastResponse(response: Response): Promise<string> {
  let body: string;
  try {
    body = (await response.text()).trim();
  } catch (err) {
    const detail = `broadcast HTTP ${response.status}, answer not readable: ${errorMessage(err)}`;
    // The status alone says a 4xx is a refusal; every other one may follow a transaction the node took.
    if (response.status >= 400 && response.status < 500) throw new Error(detail, { cause: err });
    throw new BroadcastOutcomeUnknownError(detail, { cause: err });
  }
  if (response.status === 503 && body === BROADCAST_BUSY_BODY) {
    throw new BroadcastNotSentError(retryAfterSecondsOf(response.headers.get('Retry-After')));
  }
  if (response.status >= 400 && response.status < 500) {
    throw new Error(`broadcast HTTP ${response.status}: ${body || '(empty body)'}`);
  }
  if (!response.ok) {
    throw new BroadcastOutcomeUnknownError(`broadcast HTTP ${response.status}: ${body.slice(0, 200) || '(empty body)'}`);
  }
  if (!TXID.test(body)) {
    throw new BroadcastOutcomeUnknownError(`broadcast HTTP ${response.status} without a txid: ${body.slice(0, 200) || '(empty body)'}`);
  }
  return body;
}

/**
 * A broadcast function for any send path, built from a consumer's own POST: `post` sends the hex to its `POST /api/tx` and returns
 * the `Response`; the answer is read by `txidFromBroadcastResponse`.
 *
 * A rejected `post` (a network error, an abort) throws
 * `BroadcastOutcomeUnknownError`: the request may have reached the node before
 * the connection failed, so the caller checks before it sends again.
 */
export function broadcastVia(post: (hex: string) => Promise<Response>): (hex: string) => Promise<string> {
  return async (hex: string): Promise<string> => {
    let response: Response;
    try {
      response = await post(hex);
    } catch (err) {
      throw new BroadcastOutcomeUnknownError(`broadcast request failed: ${errorMessage(err)}`);
    }
    return txidFromBroadcastResponse(response);
  };
}
