/**
 * Validation a SERVER can run, with no wallet-connector graph behind it.
 *
 * The `/core` barrel reaches the wallet connectors, so its import graph drags
 * `sats-connect`, which is a PEER dependency and is therefore absent from a
 * service that has no wallet UI. A backend importing `/core` for one validator
 * fails to resolve at require time, and the message names sats-connect rather
 * than the mistake, which is importing the broad entry for a narrow need.
 *
 * Everything re-exported here is reachable without that graph: the checks
 * themselves depend only on `@scure/btc-signer`, `@scure/base` and
 * `@noble/curves`. `verifyBip322Signature` lives under `src/wallet/` for
 * historical reasons and imports nothing from the connectors; the directory is
 * misleading, not the module.
 */
export * from './cat21-operation-gate.js';
export * from './cat21-operation-gate.types.js';

// The bid validator a seller's backend runs before it signs anything.
export {
  validateCat21BidPsbt,
} from '../cat21-bid/cat21-bid.helper.js';

// Cryptographic bid signature verification + its prevout-map types. An
// orderbook indexing untrusted bids passes the chain prevouts to the
// validator via `prevouts`; this is what proves a bid's signatures are real.
// Crypto only (@noble + @scure), no connector graph.
export {
  verifyBidInputSignatures,
  type BidPrevout,
  type BidPrevouts,
  type BidSignatureRejectionReason,
  type BidSignatureVerification,
} from '../cat21-bid/verify-bid-input-signatures.js';

// Whether the values of a bid add up once accepted, by what the caller read from
// the chain: for the bid as it comes in, and again for a stored one.
export {
  verifyBidCanConfirm,
  type BidCanConfirm,
  type BidUnconfirmableReason,
} from '../cat21-bid/verify-bid-can-confirm.js';

// Proof that a message came from the address that claims it. Crypto only.
export { verifyBip322Signature } from '../wallet/verify-bip322-signature.js';

// The price ceiling an ask is checked against.
export { MAX_ASK_SATS } from '../cat21-ask/cat21-ask.types.js';

// The cats on an output, read from cat21-ord: an ask's bundle is checked
// against it. `fetch` only, no connector graph.
export * from '../cat21-ord/cats-at-output.js';
