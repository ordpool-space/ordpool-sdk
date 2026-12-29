// ordpool-sdk public API surface.

// --- shared abstractions ---
export * from './cat21-protocol/index.js';
export * from './cat21-script/index.js';
export * from './storage-like.js';
export * from './network.js';
export * from './reconnect-backoff.js';

// --- wallet (Xverse / Leather / Unisat picker + connect flow) ---
export * from './wallet/wallet.service.js';
// Public types only — see core.ts for the rationale.
export {
  KnownOrdinalWalletType,
  type KnownOrdinalWallet,
  type WalletInfo,
  type WalletConnector,
  type WindowLike,
  type XverseAddressResponse,
  type LeatherAddressResponse,
  type LeatherAddress,
  type LeatherBtcAddress,
  type LeatherStxAddress,
  type SignMessageArgs,
  type SignMessageResult,
} from './wallet/wallet.service.types.js';
export { KnownOrdinalWallets } from './wallet/known-ordinal-wallets.js';
export { errorMessage, toWalletRequestError, WalletRequestError, type WalletRefusal } from './wallet/wallet-error.js';
export { WalletNotConnectedError } from './wallet/wallet-not-connected.js';
export { WALLET_WAITING_AFTER_MS, walletWaiting$, type WalletWaiting } from './wallet/wallet-waiting.js';
export * from './cat21-core/open-signature.js';
export { awaitsClick } from './cat21-core/awaits-click.js';
// Branded Bitcoin address types — see core.ts for the rationale.
export * from './wallet/address-types.js';
export * from './format/mempool-format.js';
export * from './format/amount-sentence.js';
export * from './format/bitcoin-rate.js';
export * from './wallet/connect-ui.js';
export { connectFailureText, WalletConnectError } from './wallet/connect-failure.js';
export * from './inscribe/inscription-properties.js';
export * from './inscribe/inscription-batch.helper.js';
export * from './inscribe/sat-offset.js';
export * from './inscribe/inscription-existence.js';
export * from './inscribe/sat-picker.js';
export * from './inscribe/padding-utxo.js';
export * from './inscribe/parent-resolve.js';
export * from './inscribe/taproot-owned-input.js';
export * from './inscribe/inscribe-errors.js';
export type { InscribeFailureCode } from './inscribe/inscribe-failure.js';
export * from './inscribe/inscription-json-metadata.js';
export * from './family/coin-check-promise.js';
export * from './family/ordpool-family.js';
export * from './wallet/wallet-capabilities.js';
export * from './wallet/wallet-picker.js';
export * from './wallet/wallet-deeplink.js';
export * from './wallet/xpub/derive-watch-only.js';
export * from './wallet/xpub/scan-watch-only.js';
export * from './wallet/xpub/cats-at-address.js';
export { NoAnswerError, READ_TIMEOUT_MS } from './cat21-core/request-limit.js';
export * from './cat21-ord/cats-at-output.js';
export * from './cat21-ord/ord-http-status-error.js';
export * from './wallet/xpub/classify-outpoint.js';
export * from './cat21-ord/inspect-cat-utxo.js';
export * from './cat21-ord/parse-ord-json.js';
export * from './wallet/xpub/make-watch-only-probe.js';

// --- cat21 mint pipeline (PSBT builder, simulator, broadcaster) ---
export * from './cat21-mint/cat21-sdk-config.js';
export * from './cat21-mint/cat21.service.js';
export * from './cat21-mint/cat21.service.helper.js';
export * from './cat21-mint/cat21.service.types.js';
export * from './cat21-mint/cat21-api.service.js';
// Framework-agnostic orchestrators (plain classes, subscribe-based) are the
// only Bitcoin-operation surface — the same ones as the /core entry.
export * from './cat21-mint/cat21-mint-orchestrator.js';
export * from './cat21-mint/cat21-mint-input-adapter.js';
export * from './cat21-mint/utxo-content.types.js';
// Test fixtures are exported only by `ordpool-sdk/testing`.
export * from './cat21-mint/rune-etching.js';
export * from './cat21-mint/rune-amount.js';
export * from './cat21-mint/recommended-funding.helper.js';
export * from './cat21-mint/mint-pre-connect-estimate.js';
export * from './cat21-fee/pre-connect-funding.js';
export * from './cat21-mint/utxo-content-scanner.service.js';
export * from './cat21-mint/sat-rarity.helper.js';

// --- cat21 fee simulation + coin selection (Layer 3, shared) ---
export * from './cat21-fee/coin-selection.helper.js';
export * from './cat21-fee/dummy-keypair.js';
export * from './cat21-fee/min-relay-fee.js';
export * from './cat21-fee/ord-coin-select.js';
export * from './cat21-fee/funding-safety.js';
export * from './cat21-fee/multi-input-funding.js';
export * from './cat21-fee/funding-blocked-error.js';
export * from './cat21-fee/funding-not-ready-error.js';
export * from './cat21-fee/funding-selection-changed-error.js';
export * from './cat21-fee/asset-spend-not-permitted-error.js';
export * from './cat21-fee/candidate-fees.js';
export { insufficientFunds, type FundedAction, type InsufficientFunds, type InsufficientFundsKind } from './cat21-fee/insufficient-funds.js';
export * from './cat21-fee/coin-card.js';
export * from './cat21-fee/funding-notice-view.js';
export * from './wallet/wallet-identity.js';
export * from './cat21-fee/funding-recommendation.service.js';
export * from './cat21-fee/ledger-labels.js';
export * from './cat21-fee/fee-tier-labels.js';
export * from './cat21-fee/fee-tier-marker.js';
export * from './cat21-fee/fee-rate-display.js';
export * from './cat21-fee/fee-rate-input.js';
export * from './cat21-fee/sat-amount-input.js';
export * from './cat21-fee/cost-line-labels.js';
export * from './cat21-fee/proceeds-ledger.js';
export * from './cat21-fee/fee-sats.js';
export * from './cat21-fee/replacement-fee.js';

// --- Framework-agnostic orchestration core (ports + async flows) ---
export * from './cat21-core/ports.js';
export * from './cat21-core/cat-utxo-content.js';
export * from './cat21-core/asset-consent.js';
export * from './cat21-core/asset-consent-facts.js';
export { rarePalindromesOn, type ContentScanSetting } from './cat21-mint/content-scan-setting.js';
export * from './cat21-core/cat-utxo-consent.js';
export * from './cat21-core/bid-cat-bundle.js';
export * from './cat21-ord/cat21-ord-cat-key.js';
export { lookupCatNumber } from './cat21-ord/cat-number.js';
export * from './cat21-core/select-funding.js';
export * from './cat21-core/dedupe-utxos.js';
export * from './cat21-core/transfer.core.js';
export * from './cat21-core/mint.core.js';
export * from './cat21-core/create-bid.core.js';
export * from './cat21-core/cat-pre-connect-estimates.js';
export * from './cat21-core/inscribe.core.js';
export * from './cat21-core/accept-bid.core.js';

// --- cat21 bid (ord-style buyer-initiated PSBT builder + seller-side validator) ---
export * from './cat21-bid/cat21-bid.helper.js';
export * from './cat21-bid/cat21-bid.types.js';
export * from './cat21-bid/bid-counterparties.js';
export * from './cat21-bid/cat21-bid-input-adapter.js';
export * from './cat21-bid/cat21-create-bid-orchestrator.js';
export * from './cat21-bid/cat21-accept-bid-orchestrator.js';
export * from './cat21-bid/decode-pasted-psbt.js';
export * from './wallet/signed-psbt.js';

// --- cat21 transfer (move a cat to another address; mints a fresh cat on the same ordinal) ---
export * from './cat21-transfer/cat21-transfer.helper.js';
export * from './cat21-transfer/cat21-transfer.types.js';
export * from './cat21-transfer/cat21-transfer-input-adapter.js';
export * from './cat21-transfer/cat21-transfer-orchestrator.js';

// --- cat21 broadcast (answer reading and failure sentences) ---
export * from './cat21-broadcast/broadcast-response.js';
export * from './cat21-broadcast/tx-failure-message.js';
export { CoinSpentUnsureError, sendUnlessOut } from './cat21-broadcast/send-unless-out.js';

// --- cat21 share (canonical CatOutpoint type + permalink query
//     builders/parsers — single source of truth for URL params and
//     outpoint shape). ---
export * from './cat21-share/index.js';

// --- cat21 ask (public "cat orderbook" ask shape). Historical
//     per-ask BIP-322 helpers are retained; the CREATE ask
//     flow now authenticates via the session-token layer below. ---
export * from './cat21-ask/cat21-ask.types.js';
export * from './cat21-ask/build-ask-message.js';
export * from './cat21-ask/verify-ask-signature.js';

// --- CAT-21 session-token capability layer (BIP-322-authed session
//     for orderbook mutations). ---
export * from './cat21-session/session-message.js';
export * from './wallet/verify-bip322-signature.js';

// --- inscribe (commit + reveal pipeline; ord-compatible envelope) ---
export * from './inscribe/inscription-envelope.js';
export * from './inscribe/inscription-cbor.js';
export * from './inscribe/inscription-commit.helper.js';
export * from './inscribe/inscription-reveal.helper.js';
export * from './inscribe/reveal-breakdown.js';
export * from './inscribe/inscription-child-reveal.helper.js';
export * from './inscribe/inscription-input-adapter.js';
export * from './inscribe/inscription-fee.helper.js';
export * from './inscribe/inscribe-pre-connect-estimate.js';
export * from './inscribe/inscription.service.helper.js';
export * from './inscribe/inscribe-package-broadcast.js';
export { EXPORT_COMMIT_WARNING } from './inscribe/keep-before-export.js';
export * from './inscribe/inscribe-history.js';
export * from './history/wallet-history.js';
export * from './history/check-history-entry.js';
export * from './history/wallet-history-store.js';
export * from './history/esplora-history-node.js';
export * from './history/send-cat-mint.js';
export * from './history/history-sentences.js';
export * from './history/resend-history-entry.js';
export * from './history/open-sends.js';
export { inscribeBatchContentId, inscribeContentId } from './history/inscribe-content-id.js';
export * from './inscribe/envelope-spend.js';
export * from './inscribe/inscribe-orchestrator.js';
export * from './inscribe/inscribe-child-orchestrator.js';
export * from './inscribe/inscribe-mint-orchestrator.js';
export * from './inscribe/inscribe-compression.helper.js';
export * from './inscribe/brotli-wasm-encoder.js';

// --- inscribe validation gate (pure helpers, same set that /core exposes) ---
export * from './inscribe-validation/index.js';

// --- agent-mode (autonomous-action policy gate) ---
export * from './agent-mode/agent-policy.helper.js';
export * from './agent-mode/agent-policy.types.js';
