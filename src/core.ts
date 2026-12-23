/**
 * `ordpool-sdk/core` — the lean entry point (`dist/core.js`).
 *
 * Re-exports the pure helpers, constants, types and the subscribe-based
 * orchestrators:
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
 * What needs no signer comes from `core-without-signers.ts`, which is its own
 * entry (`ordpool-sdk/core-without-signers`). This file adds the parts that ask
 * a connected wallet to sign.
 */

export * from './core-without-signers.js';

// --- Flows that ask a connected wallet to sign ---
export * from './cat21-mint/cat21-mint-orchestrator.js';
export * from './cat21-core/inscribe.core.js';
export * from './cat21-core/accept-bid.core.js';
export * from './cat21-transfer/cat21-transfer-orchestrator.js';
export * from './cat21-bid/cat21-create-bid-orchestrator.js';
export * from './cat21-bid/cat21-accept-bid-orchestrator.js';
export * from './inscribe/inscribe-orchestrator.js';
export * from './inscribe/inscribe-mint-orchestrator.js';
export * from './inscribe/inscribe-child-orchestrator.js';
