/**
 * `ordpool-sdk/core` — the lean entry point (`dist/core.js`).
 *
 * Re-exports the pure helpers, constants, types and the subscribe-based
 * orchestrators. The cat21-wallet extension, CLIs, GitHub Actions and any
 * plain Node service import from here:
 *
 *     import { buildCat21TransferPsbt } from 'ordpool-sdk/core';
 *
 * The main entry point (`ordpool-sdk`, ESM `dist`) re-exports everything in
 * this file PLUS the stateful, `Observable`-returning service classes
 * (`WalletService`, `Cat21Service`, `Cat21ApiService`, `UtxoContentScanner`)
 * that the frontends compose. Everything in the whole SDK is framework-
 * agnostic; the two entries differ only by whether the stateful classes are
 * included. BOTH are ESM.
 *
 * `/core` is NOT the lean server entry its name suggests: it reaches the wallet
 * connectors, so its graph drags `sats-connect`, a PEER dependency a service
 * with no wallet UI never installs. A backend that imports `/core` for one
 * validator fails to resolve, and the error names sats-connect rather than the
 * mistake. Server-facing code takes `ordpool-sdk/cat21-validation`,
 * `/cat21-session` or `/network`, which carry no connector graph and ship a
 * CommonJS build behind their `require` condition.
 *
 * Convention: when adding a new pure helper, export it from its own file AND
 * add a re-export here AND add the file to `tsconfig.core.json`'s `include`
 * list (its build is include-only, not graph-following). The architecture
 * spec in the cat21-wallet repo
 * (apps/extension/src/__architecture__/architecture.spec.ts) pins that all
 * wallet imports of SDK symbols go through `'ordpool-sdk/core'`, never
 * through bare `'ordpool-sdk'`.
 */

// --- Protocol-wide constants (postage, lockTime, per-wallet sequence) ---
export * from './cat21-protocol/index.js';

// --- Bitcoin / per-wallet script construction (used by every flow) ---
export * from './cat21-script/index.js';

// --- Network primitives ---
export * from './network.js';
export * from './reconnect-backoff.js';

// --- Wallet types (KnownOrdinalWalletType enum and friends; pure) ---
// Public types only. The bypass surface (WalletSigner, signingMap
// types, per-method input types) intentionally NOT re-exported —
// consumers reach Bitcoin operations via the operation-named
// orchestrators (cat21.service, *-orchestrator.service,
// inscribeAndBroadcast). See HARD RULE "signingMap is BANNED" in
// SDK CLAUDE.md.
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
} from './wallet/wallet.service.types.js';
export { KnownOrdinalWallets } from './wallet/known-ordinal-wallets.js';
export { errorMessage, toWalletRequestError, WalletRequestError } from './wallet/wallet-error.js';
export { WALLET_WAITING_AFTER_MS, walletWaiting$, type WalletWaiting } from './wallet/wallet-waiting.js';
export * from './cat21-core/open-signature.js';

// --- Branded Bitcoin address types (compile-time separation of
//     OrdinalsAddress vs PaymentAddress). Belongs at core so any
//     consumer — a frontend or a plain-Node bot — can opt into the
//     compile-time protection at critical boundaries.
/* jscpd:ignore-start -- entry-point barrels: index.ts (full API) and core.ts (wallet
   subset) deliberately re-export an overlapping set of modules. A shared barrel would
   merge the two entry-point contracts, which is exactly what the split prevents. */
export * from './wallet/address-types.js';
export * from './format/mempool-format.js';
export * from './format/amount-sentence.js';
export * from './wallet/connect-ui.js';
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
export * from './wallet/wallet-deeplink.js';
export * from './wallet/xpub/derive-watch-only.js';
export * from './wallet/xpub/scan-watch-only.js';
export * from './wallet/xpub/cats-at-address.js';
export * from './cat21-ord/cats-at-output.js';
export * from './cat21-ord/ord-http-status-error.js';
export * from './wallet/xpub/classify-outpoint.js';
export * from './cat21-ord/inspect-cat-utxo.js';
export * from './cat21-ord/parse-ord-json.js';
export { lookupCatNumber } from './cat21-ord/cat-number.js';
export { dedupeUtxosByOutpoint } from './cat21-core/dedupe-utxos.js';
export * from './wallet/xpub/make-watch-only-probe.js';
/* jscpd:ignore-end */

// --- CAT-21 mint (PSBT-build helpers; the stateful Cat21Service is at the
//     main entry only). ---
export * from './cat21-mint/cat21.service.helper.js';
export * from './cat21-mint/cat21.service.types.js';
export * from './cat21-mint/cat21-mint.helper.js';
export * from './cat21-mint/cat21-mint-input-adapter.js';

// --- CAT-21 mint orchestrator (subscribe-based high-level API). ---
export * from './cat21-mint/cat21-mint-orchestrator.js';

// --- CAT-21 data API: the fetch twin of the Observable-returning
//     Cat21ApiService (status + latest-cat-numbers), the shared wire
//     types, and the pure URL builders. Consumers own caching/reactivity. ---
export * from './cat21-mint/cat21-api.types.js';
export * from './cat21-mint/cat21-api.urls.js';
export * from './cat21-mint/cat21-api.fetch.js';

// --- UTXO content-safety scanner: pure types + detection primitives.
//     The stateful `UtxoContentScanner` class stays in the main entry
//     only; the pure detection primitives (bucketOf, rune-name
//     extraction, thresholds, all type aliases) belong at core so
//     bots, cat21-wallet autonomous flows and CLIs can reach them.
//     Content-safe funding auto-pick is `selectFunding` (force-scans
//     covering candidates), not a raw bucket helper.
export * from './cat21-mint/utxo-content.types.js';
// Test fixtures are exported only by `ordpool-sdk/testing`.
export * from './cat21-mint/rune-etching.js';
export * from './cat21-mint/rune-amount.js';
export * from './cat21-mint/recommended-funding.helper.js';
export * from './cat21-mint/sat-rarity.helper.js';

// --- CAT-21 fee simulation + coin selection (shared across flows) ---
export * from './cat21-fee/coin-selection.helper.js';
export * from './cat21-fee/dummy-keypair.js';
export * from './cat21-fee/compute-psbt-vsize.helper.js';
export * from './cat21-fee/fee-sats.js';
export { insufficientFunds, type FundedAction, type InsufficientFunds, type InsufficientFundsKind } from './cat21-fee/insufficient-funds.js';
export * from './cat21-fee/min-relay-fee.js';
export * from './cat21-fee/replacement-fee.js';
export * from './cat21-fee/ord-coin-select.js';
export * from './cat21-fee/funding-safety.js';
export * from './cat21-fee/funding-blocked-error.js';
export * from './cat21-fee/funding-selection-changed-error.js';
export * from './cat21-fee/asset-spend-not-permitted-error.js';
export * from './cat21-fee/candidate-fees.js';
export * from './cat21-fee/coin-card.js';
export * from './cat21-fee/funding-notice-view.js';
export * from './cat21-fee/cost-line-labels.js';
export * from './cat21-fee/proceeds-ledger.js';
export * from './cat21-fee/ledger-labels.js';
export * from './cat21-fee/fee-tier-labels.js';
export * from './cat21-fee/fee-tier-marker.js';
export * from './cat21-fee/fee-rate-display.js';
export * from './cat21-fee/fee-rate-input.js';
export * from './cat21-fee/sat-amount-input.js';
export * from './wallet/wallet-identity.js';

// --- Orchestration core (ports + async flows; no RxJS — the single source
//     of truth all three CAT-21 paths compose) ---
export * from './cat21-core/ports.js';
export * from './cat21-core/cat-utxo-content.js';
export { READ_TIMEOUT_MS } from './cat21-core/request-limit.js';
export * from './cat21-core/asset-consent.js';
export * from './cat21-core/asset-consent-facts.js';
export { rarePalindromesOn, type ContentScanSetting } from './cat21-mint/content-scan-setting.js';
export * from './cat21-core/cat-utxo-consent.js';
export * from './cat21-core/bid-cat-bundle.js';
export * from './cat21-ord/cat21-ord-cat-key.js';
export * from './cat21-core/select-funding.js';
export * from './cat21-core/dedupe-utxos.js';
export * from './cat21-core/transfer.core.js';
export * from './cat21-core/mint.core.js';
export * from './cat21-core/create-bid.core.js';
export * from './cat21-core/inscribe.core.js';
export * from './cat21-core/accept-bid.core.js';

// --- CAT-21 transfer ---
export * from './cat21-transfer/cat21-transfer.helper.js';
export * from './cat21-transfer/cat21-transfer.types.js';
export * from './cat21-transfer/cat21-transfer-input-adapter.js';

// --- CAT-21 transfer framework-agnostic orchestrator (subscribe-based). ---
export * from './cat21-transfer/cat21-transfer-orchestrator.js';

// --- CAT-21 bid (ord-style bid builder + seller validator) ---
export * from './cat21-bid/cat21-bid.helper.js';
export * from './cat21-bid/cat21-bid.types.js';
export * from './cat21-bid/bid-counterparties.js';
export * from './cat21-bid/cat21-bid-input-adapter.js';

// --- CAT-21 create-bid framework-agnostic orchestrator (subscribe-based). ---
export * from './cat21-bid/cat21-create-bid-orchestrator.js';

// --- CAT-21 accept-bid framework-agnostic orchestrator (subscribe-based). ---
export * from './cat21-bid/decode-pasted-psbt.js';
export * from './wallet/signed-psbt.js';
export * from './cat21-bid/cat21-accept-bid-orchestrator.js';

// --- CAT-21 broadcast (answer reading and failure sentences) ---
export * from './cat21-broadcast/broadcast-response.js';
export * from './cat21-broadcast/tx-failure-message.js';
export { CoinSpentUnsureError, sendUnlessOut } from './cat21-broadcast/send-unless-out.js';

// --- CAT-21 share (canonical CatOutpoint type + permalink query
//     builders/parsers for ask, buy, accept-bid, transfer — single
//     source of truth for URL params and outpoint shape across
//     cat21.space, cat21-wallet, and any future consumer). ---
export * from './cat21-share/index.js';

// --- CAT-21 ask (public "cat orderbook" ask shape).
//     Historical per-ask BIP-322 helpers (buildAskMessage,
//     verifyAskSignature) are retained for backward compat but
//     are no longer required by the orderbook flow — CREATE ask
//     now authenticates via the session-token layer below, same as
//     DELETE. See workspace CLAUDE.md philosophy: the orderbook
//     layer is convenience; the tamper-proof record is the PSBT +
//     Bitcoin as the ledger. ---
export * from './cat21-ask/cat21-ask.types.js';
export * from './cat21-ask/build-ask-message.js';
export * from './cat21-ask/verify-ask-signature.js';

// --- CAT-21 session-token capability layer. Prompts the user for
//     ONE BIP-322 signature per ~24h; every orderbook mutation
//     (CREATE ask, DELETE ask, DELETE bid, future capability
//     endpoints) reuses the cached session token via headers. NOT
//     used for CREATE bid (PSBT SIGHASH_ALL self-authenticates). ---
export * from './cat21-session/session-message.js';

// --- BIP-322 verification primitive. Extracted from
//     verify-ask-signature.ts so the session guard + any future
//     capability verifier share exactly one implementation. ---
export * from './wallet/verify-bip322-signature.js';

// --- Inscribe (commit + reveal pipeline; ord-compatible envelope) ---
/* jscpd:ignore-start -- entry-point barrels: the inscribe re-export run overlaps index.ts
   by design (both expose the inscribe pipeline); the index/core split is the contract. */
export * from './inscribe/inscription-envelope.js';
export * from './inscribe/inscription-cbor.js';
export * from './inscribe/inscription-commit.helper.js';
export * from './inscribe/inscription-reveal.helper.js';
export * from './inscribe/reveal-breakdown.js';
export * from './inscribe/inscription-child-reveal.helper.js';
export * from './inscribe/inscription-input-adapter.js';
export * from './inscribe/inscription-fee.helper.js';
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
export * from './inscribe/envelope-spend.js';
export * from './inscribe/inscribe-orchestrator.js';
// --- inscribe framework-agnostic mint orchestrator (subscribe-based). ---
export * from './inscribe/inscribe-mint-orchestrator.js';
export * from './inscribe/inscribe-child-orchestrator.js';
export * from './inscribe/inscribe-compression.helper.js';
/* jscpd:ignore-end */
export * from './inscribe/brotli-wasm-encoder.js';

// --- Agent-mode policy gate ---
export * from './agent-mode/agent-policy.helper.js';
export * from './agent-mode/agent-policy.types.js';

// --- Bulletproof operation validation gates ---
export * from './cat21-validation/index.js';
export * from './inscribe-validation/index.js';
