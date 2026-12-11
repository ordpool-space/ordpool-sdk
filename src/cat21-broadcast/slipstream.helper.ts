import { errorMessage } from '../wallet/wallet-error.js';
import { BroadcastOutcomeUnknownError } from './broadcast-response.js';

/**
 * # Reached only by oversize transactions
 *
 * `broadcastCat21` routes here when a tx exceeds `MAX_STANDARD_TX_WEIGHT
 * = 400 000` or the caller passes `forceChannel: 'slipstream'`. cat21-wallet
 * sends every cat21_* broadcast through `broadcastCat21`, but plain CAT-21
 * mints, transfers and offers are a few hundred vB and standard, so the
 * wallet's flows stay on the mempool channel.
 *
 * **Before relying on it**, re-verify the contract below against the live
 * OpenAPI spec and a curl probe, and bump the verification date.
 *
 * # Background
 *
 * Marathon Slipstream is a direct-to-miner submission API. Useful when the
 * public mempool would policy-reject a transaction (oversize witness,
 * non-standard scripts, datacarrier above local limits). For plain CAT-21
 * mints the public mempool path is sufficient; Slipstream is the explicit
 * fallback for oversize cases.
 *
 * The base URL is the published one. Users running their own miner relay
 * (rare) can pass an override. There is no testnet endpoint; Slipstream is
 * mainnet-only.
 *
 * # API contract, verified 2026-12-10
 *
 * Source: the published OpenAPI spec `https://slipstream.mara.com/docs/openapi.json`
 * ("Slipstream Beta API" 0.1.0-beta, schemas `TxSubmitRequest` and
 * `TxSubmitResponse`), the portal's own submit call in its bundle
 * `assets/index-Bed0AVib.js` (`LG = async t => (await Oe.post(rl, t)).data`
 * with `rl = "https://slipstream.mara.com/api/transactions"`, no
 * `Authorization` header), and a curl probe with an undecodable hex.
 *
 * Endpoint:  POST https://slipstream.mara.com/api/transactions
 * Body:      `{ "tx_hex": "<raw tx hex>", "client_code"?: "<code>" }`
 * Auth:      none. The spec declares no security scheme. `client_code` is
 *            optional and "used to apply a reduced fee rate threshold";
 *            MARA issues it via foundation@mara.com.
 * Success:   `{ "status": "success", "message": "<txid>" }`
 * Error:     `{ "status": "error", "message": "<reason>" }`, HTTP 400 for a
 *            rejected tx. The schema allows `status: "error"` on any
 *            response, so a 2xx is not success by itself.
 * Fee floor: the higher of 2x the current mempool priority rate or
 *            2 sat/vB (spec description, `/api/system`
 *            `slipstream_fee_rate_floor`). Below it the submit is refused.
 *
 *     curl -X POST https://slipstream.mara.com/api/transactions \
 *          -H 'Content-Type: application/json' -d '{"tx_hex":"0100"}'
 *     -> 400 {"status":"error","message":"Failed to deserialize transaction"}
 */
export const SLIPSTREAM_DEFAULT_BASE_URL = 'https://slipstream.mara.com';

/** Path component appended to the base URL for the submit endpoint. */
export const SLIPSTREAM_SUBMIT_PATH = '/api/transactions';

/** JSON body field name carrying the raw tx hex. */
export const SLIPSTREAM_BODY_TX_FIELD = 'tx_hex';

/** JSON body field name carrying the optional client (discount) code. */
export const SLIPSTREAM_BODY_CLIENT_CODE_FIELD = 'client_code';

/** What `submitToSlipstream` returns: the txid Slipstream accepted. */
export interface SlipstreamSubmitResponse {
  txid: string;
}

/**
 * Slipstream's response envelope (`TxSubmitResponse`), for success and
 * error alike: `message` carries the txid on success, the reason otherwise.
 */
interface SlipstreamEnvelope {
  status: string;
  message: string;
}

const TXID_HEX = /^[0-9a-f]{64}$/i;

export interface SubmitToSlipstreamOptions {
  /** Override base URL, e.g. for a self-hosted miner relay. */
  baseUrl?: string;
  /**
   * Optional Slipstream client code (`client_code`). It lowers the fee
   * floor for that client; it is not authentication. Omitted means the
   * public floor applies.
   */
  clientCode?: string;
  signal?: AbortSignal;
  /**
   * `fetch` impl. Defaults to the global `fetch`. Allows tests + Node
   * environments without a configured global to inject a polyfill.
   */
  fetchImpl?: typeof fetch;
}

/**
 * Submit a single raw transaction (hex) to Slipstream. Returns the txid
 * Slipstream accepted, which is also the txid the network will see.
 *
 * A refusal throws a plain `Error`: a `4xx`, or an envelope whose `status`
 * is not `"success"`. Nothing was accepted. Every answer that may come after
 * Slipstream took the transaction throws `BroadcastOutcomeUnknownError`: a
 * rejected request (network error, abort), any other non-2xx (a `5xx`), a 2xx
 * without the envelope, and a success whose `message` is not a 64-hex txid.
 * The caller either falls back to the standard mempool broadcast or surfaces
 * the error, never retries blindly: a resend of an accepted tx is a double
 * submission.
 *
 * Uses `fetch + AbortController` (no axios per SDK convention).
 */
export async function submitToSlipstream(
  rawTxHex: string,
  options: SubmitToSlipstreamOptions = {}
): Promise<SlipstreamSubmitResponse> {
  if (!rawTxHex || typeof rawTxHex !== 'string') {
    throw new Error('rawTxHex must be a non-empty string');
  }

  const url = `${options.baseUrl ?? SLIPSTREAM_DEFAULT_BASE_URL}${SLIPSTREAM_SUBMIT_PATH}`;
  const fetchFn = options.fetchImpl ?? fetch;

  const body: Record<string, string> = { [SLIPSTREAM_BODY_TX_FIELD]: rawTxHex };
  if (options.clientCode) {
    body[SLIPSTREAM_BODY_CLIENT_CODE_FIELD] = options.clientCode;
  }

  let res: Response;
  try {
    res = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: options.signal,
    });
  } catch (err) {
    throw new BroadcastOutcomeUnknownError(`Slipstream request failed: ${errorMessage(err)}`);
  }

  const text = await safeReadText(res);
  let envelope: SlipstreamEnvelope | null = null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (isSlipstreamEnvelope(parsed)) envelope = parsed;
  } catch {
    // not JSON, handled below
  }

  if (!res.ok) {
    const detail = envelope?.message ?? (text.slice(0, 200) || '(empty body)');
    if (res.status >= 400 && res.status < 500) {
      throw new Error(`Slipstream rejected submission with HTTP ${res.status}: ${detail}`);
    }
    throw new BroadcastOutcomeUnknownError(`Slipstream answered HTTP ${res.status}: ${detail}`);
  }
  if (!envelope) {
    throw new BroadcastOutcomeUnknownError(
      `Slipstream answered HTTP ${res.status} without a status/message envelope: ${text.slice(0, 200) || '(empty body)'}`,
    );
  }
  if (envelope.status !== 'success') {
    throw new Error(`Slipstream rejected submission (status "${envelope.status}"): ${envelope.message}`);
  }
  if (!TXID_HEX.test(envelope.message)) {
    throw new BroadcastOutcomeUnknownError(`Slipstream reported success without a txid in "message": ${envelope.message}`);
  }
  return { txid: envelope.message.toLowerCase() };
}

function isSlipstreamEnvelope(body: unknown): body is SlipstreamEnvelope {
  return (
    typeof body === 'object' &&
    body !== null &&
    typeof (body as { status?: unknown }).status === 'string' &&
    typeof (body as { message?: unknown }).message === 'string'
  );
}

async function safeReadText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return '';
  }
}
