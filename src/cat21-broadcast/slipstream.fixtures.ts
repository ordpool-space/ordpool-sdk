/**
 * Slipstream response shapes, captured 2026-12-10.
 *
 * - Success: `TxSubmitResponse` in `https://slipstream.mara.com/docs/openapi.json`
 *   ("Slipstream Beta API" 0.1.0-beta), example `{"message":"<txid>","status":"success"}`.
 *   A real submission costs a mainnet fee, so a synthetic 64-hex value stands
 *   in for `<txid>`.
 * - Rejected tx: live curl probe, `POST /api/transactions` with `{"tx_hex":"0100"}`,
 *   HTTP 400 and the body below verbatim.
 */

/** A 64-hex txid in the `message` slot of the success envelope. */
export const SLIPSTREAM_FIXTURE_TXID = 'ab'.repeat(32);

export const SLIPSTREAM_SUBMIT_SUCCESS = {
  message: SLIPSTREAM_FIXTURE_TXID,
  status: 'success',
} as const;

export const SLIPSTREAM_SUBMIT_REJECTED_400 = {
  status: 'error',
  message: 'Failed to deserialize transaction',
} as const;
