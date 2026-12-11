/**
 * Harness entry point bundled by esbuild for the Xverse E2E specs
 * under `e2e/playwright/specs/`. The bundle imports the real SDK
 * connectors / signers + helpers and exposes them on `window` so
 * Playwright can drive them via `page.evaluate`.
 *
 * Nothing under here is framework-specific. Connector + signer + helper
 * code is plain TS that depends on `sats-connect`, `@noble/curves`,
 * `@scure/base`, `@scure/btc-signer`. esbuild bundles all of that
 * into a single ESM file for the browser.
 */

import { firstValueFrom, of } from 'rxjs';
import { p2wpkh, p2tr, Transaction } from '@scure/btc-signer';
import { sha256 } from '@noble/hashes/sha2';
import { getProviderById, getProviders } from 'sats-connect';

import { xverseConnector } from '../../../src/wallet/connectors/xverse.connector';
import { unisatConnector } from '../../../src/wallet/connectors/unisat.connector';
import { leatherConnector } from '../../../src/wallet/connectors/leather.connector';
import { cat21walletConnector } from '../../../src/wallet/connectors/cat21wallet.connector';
import { wizzConnector } from '../../../src/wallet/connectors/wizz.connector';
import { okxConnector } from '../../../src/wallet/connectors/okx.connector';
import { phantomConnector } from '../../../src/wallet/connectors/phantom.connector';
import { albyConnector } from '../../../src/wallet/connectors/alby.connector';
import { findSignerOrThrow } from '../../../src/wallet/signers';
import { verifyBip322Signature } from '../../../src/wallet/verify-bip322-signature';
import { createTransaction } from '../../../src/cat21-mint/cat21.service.helper';
import { createInscribeTransactions, createChildInscribeTransactions } from '../../../src/inscribe/inscription.service.helper';
import { buildCat21TransferPsbt } from '../../../src/cat21-transfer/cat21-transfer.helper';
import { buildCat21BuyOfferPsbt } from '../../../src/cat21-offer/cat21-offer.helper';
import { Network, toScureNetwork } from '../../../src/network';
import { KnownOrdinalWalletType } from '../../../src/wallet/wallet.service.types';
import type { TxnOutput } from '../../../src/cat21-mint/cat21.service.types';

/** `readProviderSlots()`'s answer. */
export interface ProviderSlots {
  leatherProviderName: string | null;
  cat21ProviderName: string | null;
  btcProviders: Array<{ id: string; name: string }>;
  byIdName: string | null;
  byIdIsWindowLeatherProvider: boolean;
}

declare global {
  interface Window {
    ordpoolSdkHarness: {
      /**
       * Generic operation dispatcher. Builds the operation's PSBT via
       * the SDK, asks the wallet's signer for that operation
       * (`signSingleFundingInput` for mint + inscribe-commit, future
       * methods for RBF / CPFP / etc.), and returns the signed
       * wire-tx bytes. Spec broadcasts.
       *
       * Wallet-specific test quirks (cross-network-keys "tell the
       * mainnet-only wallet it's signing mainnet, hand it regtest
       * PSBT bytes" trick used by Leather / Unisat / Wizz / OKX
       * / Phantom) are handled inside this method; specs stay
       * wallet-agnostic.
       *
       * Phantom mint / inscribe specs assert connect-step rejection
       * and never reach runOperation.
       */
      runOperation(input: RunOperationMintInput): Promise<RunOperationMintResult>;
      runOperation(input: RunOperationInscribeInput): Promise<RunOperationInscribeResult>;
      runOperation(input: RunOperationInscribeChildInput): Promise<RunOperationInscribeChildResult>;
      runOperation(input: RunOperationTransferInput): Promise<RunOperationTransferResult>;
      runOperation(input: RunOperationCreateOfferInput): Promise<RunOperationCreateOfferResult>;
      runOperation(input: RunOperationAcceptOfferInput): Promise<RunOperationAcceptOfferResult>;
      runOperation(input: RunOperationInput): Promise<RunOperationResult>;

      /**
       * Sign-message roundtrip: the connected wallet signs `message` under its
       * mainnet-view ordinals `address` (BIP-322), and the harness verifies the
       * returned signature with the SDK's `verifyBip322Signature`. Proves the
       * SignMessage capability end-to-end (real extension → valid signature).
       * No chain interaction — message signing never broadcasts.
       */
      signMessage(input: { walletType: KnownOrdinalWalletType; address: string; message: string }): Promise<{
        signature: string;
        verified: boolean;
        reason: string | null;
      }>;

      detectXverse(): boolean;
      connectXverse(network: 'mainnet' | 'testnet3' | 'testnet4' | 'regtest'): Promise<{
        type: KnownOrdinalWalletType;
        ordinalsAddress: string;
        ordinalsPublicKey: string;
        paymentAddress: string;
        paymentPublicKey: string;
        signingSupported: boolean;
      }>;
      detectUnisat(): boolean;
      connectUnisat(): Promise<{
        type: KnownOrdinalWalletType;
        ordinalsAddress: string;
        ordinalsPublicKey: string;
        paymentAddress: string;
        paymentPublicKey: string;
        signingSupported: boolean;
      }>;
      /** Derive the bcrt1q + bcrt1p addresses from a mainnet pubkey. */
      deriveRegtestAddresses(paymentPublicKeyHex: string): {
        paymentAddress: string;
        ordinalsAddress: string;
      };
      /**
       * Subscribe to Unisat onAccountChange and capture the
       * post-change WalletInfo via re-connect. Returns a promise
       * that resolves the next time the event fires. The test
       * triggers the event by calling
       * `window.unisat.switchNetwork('mainnet'|'testnet')`.
       */
      armUnisatAccountChangeProbe(): Promise<{
        ordinalsAddress: string;
        paymentAddress: string;
        paymentPublicKey: string;
      }>;
      detectLeather(): boolean;
      /**
       * Who holds the provider slots on this page, read the way a dapp reads
       * them: the product name behind `window.LeatherProvider` and
       * `window.Cat21Provider`, the WBIP004 `btc_providers` list, and what
       * sats-connect's `getProviderById('LeatherProvider')` resolves to.
       */
      readProviderSlots(): ProviderSlots;
      connectLeather(): Promise<{
        type: KnownOrdinalWalletType;
        ordinalsAddress: string;
        ordinalsPublicKey: string;
        paymentAddress: string;
        paymentPublicKey: string;
        signingSupported: boolean;
      }>;
      detectCat21Wallet(): boolean;
      connectCat21Wallet(): Promise<{
        type: KnownOrdinalWalletType;
        ordinalsAddress: string;
        ordinalsPublicKey: string;
        paymentAddress: string;
        paymentPublicKey: string;
        signingSupported: boolean;
      }>;
      detectWizz(): boolean;
      connectWizz(): Promise<{
        type: KnownOrdinalWalletType;
        ordinalsAddress: string;
        ordinalsPublicKey: string;
        paymentAddress: string;
        paymentPublicKey: string;
        signingSupported: boolean;
      }>;
      detectOkx(): boolean;
      connectOkx(): Promise<{
        type: KnownOrdinalWalletType;
        ordinalsAddress: string;
        ordinalsPublicKey: string;
        paymentAddress: string;
        paymentPublicKey: string;
        signingSupported: boolean;
      }>;
      detectPhantom(): boolean;
      connectPhantom(): Promise<{
        type: KnownOrdinalWalletType;
        ordinalsAddress: string;
        ordinalsPublicKey: string;
        paymentAddress: string;
        paymentPublicKey: string;
        signingSupported: boolean;
      }>;
      detectAlby(): boolean;
      connectAlby(): Promise<{
        type: KnownOrdinalWalletType;
        ordinalsAddress: string;
        ordinalsPublicKey: string;
        paymentAddress: string;
        paymentPublicKey: string;
        signingSupported: boolean;
      }>;
    };
  }
}

export interface MintRequest {
  utxo: { txid: string; vout: number; value: number };
  paymentAddress: string;
  paymentPublicKey: string;     // hex
  recipientAddress: string;
  feeSats: number;
}

/**
 * Inscribe request shape. The wallet only signs the COMMIT — the
 * reveal is finalized inside `createInscribeTransactions` with a
 * fresh ephemeral key. That ephemeral key is then RETURNED on the
 * result (`ephemeral.privKey`) so the consumer can rebuild
 * alternate reveals later (redirect, RBF, recover-to-self, bundle).
 * Consumers persist it the same way they persist any other
 * money-bearing hot key.
 *
 * `bodyHex` and `contentType` define the inscription payload. The
 * `feeRatePerVbyte` is applied identically to commit + reveal per
 * the CPFP universal pattern; the orchestrator simulates fees.
 * `recipientAddress` is where the inscription lands (P2TR
 * recommended for ord-theory clarity).
 */
export interface InscribeRequest {
  utxo: { txid: string; vout: number; value: number };
  paymentAddress: string;
  paymentPublicKey: string;       // hex (compressed 33-byte)
  recipientAddress: string;
  bodyHex: string;                // inscription body bytes, hex
  contentType?: string;
  feeRatePerVbyte: number;
}

export interface InscribeSignedResult {
  /** Wallet-signed commit, broadcastable wire tx hex. */
  commitHex: string;
  /** Orchestrator-signed reveal, broadcastable wire tx hex. */
  revealHex: string;
  /** SegWit commit txid (witness-independent — matches whatever the wallet finalizes). */
  commitTxid: string;
  /** Reveal txid (already finalized). */
  revealTxid: string;
  /**
   * Ephemeral private key as hex (bearer instrument for the commit
   * output). Consumers persist this; specs assert it's returned.
   */
  ephemeralPrivKeyHex: string;
  /** Ephemeral x-only pubkey as hex. */
  ephemeralPubkeyXonlyHex: string;
}

/* ──────────────────────────  Generic dispatch  ────────────────────────── */

/**
 * Common funding-input shape used by every operation. Same shape as
 * `MintRequest.utxo` and `InscribeRequest.utxo`, hoisted for reuse.
 */
export interface RunOperationFundingInput {
  utxo: { txid: string; vout: number; value: number };
  paymentAddress: string;
  paymentPublicKey: string; // hex
}

export interface RunOperationMintInput extends RunOperationFundingInput {
  kind: 'mint';
  /** Wallet identifier — string-equivalent to KnownOrdinalWalletType. */
  walletType: `${KnownOrdinalWalletType}`;
  recipientAddress: string;
  feeSats: number;
}

export interface RunOperationInscribeInput extends RunOperationFundingInput {
  kind: 'inscribe';
  /** Wallet identifier — string-equivalent to KnownOrdinalWalletType. */
  walletType: `${KnownOrdinalWalletType}`;
  recipientAddress: string;
  bodyHex: string;
  contentType?: string;
  feeRatePerVbyte: number;
}

/**
 * Child inscribe — the wallet owns a PARENT inscription at its ordinals
 * (Taproot) address; this operation inscribes a CHILD whose reveal also
 * spends the parent UTXO (proving control) and returns it to the same
 * ordinals address, which is what makes ord recognise the provenance
 * link. Two wallet signatures: the commit funding input
 * (`signSingleFundingInput`) then the reveal's parent input
 * (`signChildRevealParentInputs`, P2TR key-path at the ordinals address,
 * with the ephemeral commit input already finalized).
 *
 * `utxo`/`paymentPublicKey` fund the commit (same as a normal inscribe);
 * `parentUtxo`/`parentReturnAddress` carry the parent's on-the-wire UTXO
 * bytes + where it returns.
 */
export interface RunOperationInscribeChildInput extends RunOperationFundingInput {
  kind: 'inscribe-child';
  /** Wallet identifier — string-equivalent to KnownOrdinalWalletType. */
  walletType: `${KnownOrdinalWalletType}`;
  /** Where the CHILD inscription lands. */
  recipientAddress: string;
  bodyHex: string;
  contentType?: string;
  feeRatePerVbyte: number;
  /** The parent inscription id (`<txid>i<index>`) — the `parent` tag. */
  parentInscriptionId: string;
  /** The parent inscription's current UTXO (P2TR at the ordinals address). */
  parentUtxo: {
    txid: string;
    vout: number;
    value: number;
    scriptPubKeyHex: string;
    tapInternalKeyHex: string;
  };
  /** Where the parent returns — the wallet's ordinals address. */
  parentReturnAddress: string;
}

/**
 * Cat21 transfer — the wallet currently owns a cat at its ordinals
 * (Taproot) address; this operation moves the cat to `recipientAddress`
 * and returns change to `senderChangeAddress`. The signer drives a
 * multi-input flow: input 0 (Taproot cat at ordinalsAddress) plus N
 * funding inputs (P2WPKH at paymentAddress). Every input is signed
 * SIGHASH_ALL.
 *
 * `catInput` and `fundingInputs` carry the on-the-wire UTXO bytes the
 * builder needs (scriptPubKey, tapInternalKey for the Taproot cat).
 * The harness assembles the PSBT via `buildCat21TransferPsbt`,
 * dispatches `signer.signTransfer`, captures the finalized wire-tx
 * hex via the broadcast callback (the spec broadcasts via electrs).
 */
export interface RunOperationTransferInput {
  kind: 'transfer';
  walletType: `${KnownOrdinalWalletType}`;
  /** The cat UTXO (Taproot at ordinalsAddress). Value must equal CAT21_POSTAGE_SATS=546. */
  catInput: {
    txid: string;
    vout: number;
    value: number;
    /** Hex-encoded scriptPubKey of the cat UTXO (Taproot v1 = OP_1 || 0x20 || x-only-pubkey). */
    scriptPubKeyHex: string;
    /** Hex-encoded x-only internal key required for BIP-341 key-path spends. */
    tapInternalKeyHex: string;
  };
  /** Funding UTXOs at paymentAddress (P2WPKH bcrt1q). */
  fundingInputs: ReadonlyArray<{
    txid: string;
    vout: number;
    value: number;
    /** Hex-encoded scriptPubKey of the funding UTXO. */
    scriptPubKeyHex: string;
  }>;
  /** The wallet's ordinals (Taproot) address — where input 0 lives. */
  ordinalsAddress: string;
  /** The wallet's payment (P2WPKH) address — where inputs 1..N live. */
  paymentAddress: string;
  recipientAddress: string;
  senderChangeAddress: string;
  feeSats: number;
}

export interface RunOperationTransferResult {
  kind: 'transfer';
  /** Finalized wire-tx hex captured from the signer's broadcast callback. */
  txHex: string;
  /** Txid computed from the UNSIGNED PSBT; see RunOperationMintResult.expectedTxid. */
  expectedTxid: string;
}

/**
 * Cat21 buy-offer create (wallet is the BUYER). The seller already
 * owns a cat at `sellerInput`; the wallet supplies the buyer funding
 * UTXOs and signs them — input 0 (the seller's cat) stays UNSIGNED
 * so the seller can sign it later (SIGHASH_ALL → no byte can change).
 *
 * The harness builds the PSBT via `buildCat21BuyOfferPsbt`,
 * dispatches `signer.signOfferCreatePsbt` (which signs inputs 1..N
 * at paymentAddress only, returns the partial-sig PSBT bytes; no
 * broadcast). The spec finishes the PSBT off-band — seller signs
 * input 0 with their own key, finalize, broadcast.
 */
export interface RunOperationCreateOfferInput {
  kind: 'createOffer';
  walletType: `${KnownOrdinalWalletType}`;
  /** Seller's cat UTXO (value=546). Stays unsigned on emit. */
  sellerInput: {
    txid: string;
    vout: number;
    value: number;
    scriptPubKeyHex: string;
  };
  /** Buyer (wallet) funding UTXOs at paymentAddress (P2WPKH). */
  buyerInputs: ReadonlyArray<{
    txid: string;
    vout: number;
    value: number;
    scriptPubKeyHex: string;
  }>;
  /** The wallet's payment address — where buyer inputs live. */
  paymentAddress: string;
  buyerReceiveAddress: string;
  sellerPaymentAddress: string;
  buyerChangeAddress: string;
  priceSats: number;
  feeSats: number;
}

export interface RunOperationCreateOfferResult {
  kind: 'createOffer';
  /** Partial-sig PSBT hex: buyer inputs are signed; input 0 (seller) is not. */
  signedPsbtHex: string;
  /**
   * Txid computed from the UNSIGNED PSBT BEFORE either party signed
   * (buyer-pre-signed PSBT is what the wallet emits; the unsigned
   * underlying tx is what determines the final txid because SegWit
   * txid is witness-independent). The on-chain txid after the seller
   * signs and broadcasts MUST equal this. See
   * RunOperationMintResult.expectedTxid for the full rationale.
   */
  expectedTxid: string;
}

/**
 * Cat21 buy-offer accept (wallet is the SELLER). The buyer already
 * built and pre-signed a buy-offer PSBT against the wallet's cat
 * UTXO at input 0. The wallet signs input 0 with its ordinals key
 * (SIGHASH_ALL), the signer finalizes the now-complete PSBT and
 * emits the wire-tx via the broadcast callback. The spec broadcasts.
 */
export interface RunOperationAcceptOfferInput {
  kind: 'acceptOffer';
  walletType: `${KnownOrdinalWalletType}`;
  /** Buyer-pre-signed PSBT bytes, hex. */
  psbtHex: string;
  /** The wallet's ordinals (Taproot) address — where the cat (input 0) lives. */
  ordinalsAddress: string;
  /** The wallet's ordinals x-only (or 33-byte) pubkey hex — input 0's internal key. */
  ordinalsPublicKey: string;
}

export interface RunOperationAcceptOfferResult {
  kind: 'acceptOffer';
  txHex: string;
  /** Txid computed from the UNSIGNED PSBT; see RunOperationMintResult.expectedTxid. */
  expectedTxid: string;
}

export type RunOperationInput =
  | RunOperationMintInput
  | RunOperationInscribeInput
  | RunOperationInscribeChildInput
  | RunOperationTransferInput
  | RunOperationCreateOfferInput
  | RunOperationAcceptOfferInput;

export interface RunOperationMintResult {
  kind: 'mint';
  /** Wallet-signed, scure-finalized wire-tx hex. Spec broadcasts. */
  txHex: string;
  /**
   * Txid computed from the UNSIGNED PSBT BEFORE the wallet sees it.
   * The on-chain txid MUST equal this value (SegWit txid is
   * witness-independent — non-witness bytes determine it, and SIGHASH_ALL
   * commits to those non-witness bytes). A mismatch means the wallet
   * tampered with inputs/outputs/locktime/sequence between unsigned and
   * broadcast. Pin to catch any "wallet quietly dropped lockTime=21
   * before signing" regression — the property HARD RULE #1 in
   * cat21-wallet's CLAUDE.md depends on.
   */
  expectedTxid: string;
}

export interface RunOperationInscribeResult {
  kind: 'inscribe';
  /** Wallet-signed commit wire-tx hex. */
  commitHex: string;
  /** Ephemeral-key-signed reveal wire-tx hex. */
  revealHex: string;
  /** Computed commit txid (SegWit witness-independent). */
  commitTxid: string;
  /** Computed reveal txid. */
  revealTxid: string;
  /** Ephemeral bearer key as hex. */
  ephemeralPrivKeyHex: string;
  /** Ephemeral x-only pubkey as hex. */
  ephemeralPubkeyXonlyHex: string;
}

export interface RunOperationInscribeChildResult {
  kind: 'inscribe-child';
  /** Wallet-signed commit wire-tx hex. */
  commitHex: string;
  /**
   * Reveal wire-tx hex: input 0 (parent) signed by the WALLET, input 1
   * (commit) pre-finalized with the ephemeral key.
   */
  revealHex: string;
  /** Computed commit txid (SegWit witness-independent). */
  commitTxid: string;
  /** Computed reveal txid (witness-independent). */
  revealTxid: string;
  /** The child's inscription id (`<revealTxid>i0`). */
  childInscriptionId: string;
  /** Ephemeral bearer key as hex. */
  ephemeralPrivKeyHex: string;
  /** Ephemeral x-only pubkey as hex. */
  ephemeralPubkeyXonlyHex: string;
}

export type RunOperationResult =
  | RunOperationMintResult
  | RunOperationInscribeResult
  | RunOperationInscribeChildResult
  | RunOperationTransferResult
  | RunOperationCreateOfferResult
  | RunOperationAcceptOfferResult;

const statusEl = () => document.getElementById('status')!;
const outputEl = () => document.getElementById('output')!;

function log(label: string, payload: unknown): void {
  const line = `[${new Date().toISOString()}] ${label}: ${JSON.stringify(payload, null, 2)}`;
  outputEl().textContent = `${outputEl().textContent}\n${line}`;
}

/**
 * Xverse's content script injects `window.XverseProviders`
 * asynchronously after page load. Poll until it's there before
 * any sats-connect call; otherwise getAddress hangs and the page
 * never resolves.
 */
async function waitForXverseProvider(timeoutMs = 15_000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (xverseConnector.detect(window)) return true;
    await new Promise(r => setTimeout(r, 100));
  }
  return false;
}

window.ordpoolSdkHarness = {
  // Declared below as hoisted functions, so the harness is one complete object
  // rather than a literal patched afterwards: assigning the three later leaves
  // a window of frames where a spec can reach a harness that lacks them.
  runOperation,
  signMessage,
  deriveRegtestAddresses,

  detectXverse(): boolean {
    return xverseConnector.detect(window);
  },

  async connectXverse(network) {
    const detected = await waitForXverseProvider();
    if (!detected) {
      throw new Error('Xverse provider not injected on the harness page within 15s');
    }
    statusEl().textContent = `connecting to xverse on ${network}…`;
    const networkEnum =
      network === 'mainnet'  ? Network.Mainnet  :
      network === 'testnet3' ? Network.Testnet3 :
      network === 'testnet4' ? Network.Testnet4 :
                                Network.Regtest;
    const info = await firstValueFrom(xverseConnector.connect(networkEnum));
    statusEl().textContent = `connected: ${info.paymentAddress}`;
    log('connectXverse.result', info);
    return info;
  },

  detectUnisat(): boolean {
    return unisatConnector.detect(window);
  },

  async connectUnisat() {
    // Unisat injects window.unisat via its content script. Poll for
    // it the same way the Xverse path does.
    const start = Date.now();
    while (Date.now() - start < 15_000) {
      if (unisatConnector.detect(window)) break;
      await new Promise(r => setTimeout(r, 100));
    }
    if (!unisatConnector.detect(window)) {
      throw new Error('Unisat provider not injected on the harness page within 15s');
    }
    statusEl().textContent = `connecting to unisat…`;
    // unisatConnector.connect ignores the network arg (Unisat's
    // network is selected internally via the wallet UI), so pass
    // Mainnet for symmetry.
    const info = await firstValueFrom(unisatConnector.connect(Network.Mainnet));
    statusEl().textContent = `connected: ${info.paymentAddress}`;
    log('connectUnisat.result', info);
    return info;
  },

  async armUnisatAccountChangeProbe() {
    // Subscribe to onAccountChange. When the event fires we re-call
    // connect() to fetch the NEW WalletInfo (the SDK contract).
    // Wrap the whole thing in a promise the test can await.
    return new Promise<{ ordinalsAddress: string; paymentAddress: string; paymentPublicKey: string }>((resolve, reject) => {
      if (!unisatConnector.onAccountChange) {
        reject(new Error('unisatConnector.onAccountChange is missing'));
        return;
      }
      const unsubscribe = unisatConnector.onAccountChange(() => {
        unsubscribe();
        firstValueFrom(unisatConnector.connect(Network.Mainnet))
          .then(info => {
            statusEl().textContent = `account changed: ${info.paymentAddress}`;
            log('unisat.account-change.refetched', info);
            resolve({
              ordinalsAddress: info.ordinalsAddress,
              paymentAddress: info.paymentAddress,
              paymentPublicKey: info.paymentPublicKey,
            });
          })
          .catch(reject);
      });
      log('unisat.account-change.armed', { subscribed: true });
    });
  },

  detectLeather(): boolean {
    return leatherConnector.detect(window);
  },

  readProviderSlots(): ProviderSlots {
    const w = window as unknown as Record<string, { getProductInfo?: () => { name?: string } } | undefined>;
    const nameOf = (p: { getProductInfo?: () => { name?: string } } | undefined): string | null => p?.getProductInfo?.().name ?? null;
    const byId = getProviderById('LeatherProvider') as { getProductInfo?: () => { name?: string } } | undefined;
    return {
      leatherProviderName: nameOf(w.LeatherProvider),
      cat21ProviderName: nameOf(w.Cat21Provider),
      btcProviders: getProviders().map((p) => ({ id: p.id, name: p.name })),
      byIdName: nameOf(byId),
      byIdIsWindowLeatherProvider: byId !== undefined && byId === w.LeatherProvider,
    };
  },

  async connectLeather() {
    // Leather injects window.LeatherProvider via its content script.
    const start = Date.now();
    while (Date.now() - start < 15_000) {
      if (leatherConnector.detect(window)) break;
      await new Promise(r => setTimeout(r, 100));
    }
    if (!leatherConnector.detect(window)) {
      throw new Error('Leather provider not injected on the harness page within 15s');
    }
    statusEl().textContent = `connecting to leather…`;
    // leatherConnector.connect ignores the network arg (Leather
    // doesn't accept one on the getAddresses RPC).
    const info = await firstValueFrom(leatherConnector.connect(Network.Mainnet));
    statusEl().textContent = `connected: ${info.paymentAddress}`;
    log('connectLeather.result', info);
    return info;
  },

  detectCat21Wallet(): boolean {
    return cat21walletConnector.detect(window);
  },
  async connectCat21Wallet() {
    // Cat21 Wallet injects window.Cat21Provider; it can also be
    // discovered via the WBIP004 window.btc_providers array.
    // cat21walletConnector.detect() handles both paths.
    const start = Date.now();
    while (Date.now() - start < 15_000) {
      if (cat21walletConnector.detect(window)) break;
      await new Promise(r => setTimeout(r, 100));
    }
    if (!cat21walletConnector.detect(window)) {
      // Diagnostic dump — what providers ARE visible on the harness?
      // Surface lets us tell "wallet injected at LeatherProvider only"
      // (stale-build / shim-only) from "wallet didn't inject at all"
      // (content-script ran but Cat21Provider Object.defineProperty
      // is gone from inpage.js) from "different binary entirely".
      const w = window as unknown as Record<string, unknown>;
      const probe = (key: string) => {
        const v = w[key] as { isCat21?: boolean; isLeather?: boolean } | undefined;
        if (!v) return `${key}=undefined`;
        return `${key}={isCat21:${v.isCat21}, isLeather:${v.isLeather}}`;
      };
      const btcProviders = w.btc_providers;
      const dump = [
        probe('Cat21Provider'),
        probe('LeatherProvider'),
        probe('HiroWalletProvider'),
        `btc_providers=${Array.isArray(btcProviders) ? JSON.stringify((btcProviders as Array<{ id?: string }>).map(p => p?.id)) : typeof btcProviders}`,
      ].join('  ');
      log('connectCat21Wallet.no-provider', dump);
      throw new Error('Cat21 Wallet provider not injected on the harness page within 15s. ' + dump);
    }
    statusEl().textContent = `connecting to cat21-wallet…`;
    const info = await firstValueFrom(cat21walletConnector.connect(Network.Mainnet));
    statusEl().textContent = `connected: ${info.paymentAddress}`;
    log('connectCat21Wallet.result', info);
    return info;
  },

  detectWizz(): boolean {
    return wizzConnector.detect(window);
  },

  async connectWizz() {
    // Wizz is a Unisat fork; its content script injects window.wizz.
    const start = Date.now();
    while (Date.now() - start < 15_000) {
      if (wizzConnector.detect(window)) break;
      await new Promise(r => setTimeout(r, 100));
    }
    if (!wizzConnector.detect(window)) {
      throw new Error('Wizz provider not injected on the harness page within 15s');
    }
    statusEl().textContent = `connecting to wizz…`;
    // wizzConnector.connect ignores the network arg (network is
    // selected via the wallet UI, like Unisat).
    //
    // Wizz's per-tab session router (background.js byte 2285200)
    // rejects requestAccounts with -32603 "Connection error,
    // please try again" while `tabCheckin` is in-flight — the
    // wallet itself is telling us to retry. The bug is fatal for
    // a single-shot caller because tabCheckin can take several
    // hundred ms after window.wizz appears + getNetwork resolves.
    //
    // Retry on -32603 only; any other rejection propagates so we
    // don't mask real bugs. Crucially, the popup hasn't opened on
    // a -32603 (we see no approval URL on the failing attempts in
    // CI), so retrying doesn't orphan a stale popup.
    let info;
    let lastErr: unknown;
    for (let attempt = 1; attempt <= 6; attempt++) {
      try {
        info = await firstValueFrom(wizzConnector.connect(Network.Mainnet));
        if (attempt > 1) log('connectWizz.recovered', { attempt });
        break;
      } catch (e) {
        lastErr = e;
        const err = e as { code?: number };
        if (err?.code !== -32603) break;
        log('connectWizz.retry-32603', { attempt });
        await new Promise(r => setTimeout(r, 500));
      }
    }
    if (!info) {
      const err = lastErr as { code?: number; message?: string; toString?: () => string };
      const msg = err?.message ?? err?.toString?.() ?? JSON.stringify(err);
      const code = err?.code !== undefined ? ` (code=${err.code})` : '';
      throw new Error(`wizzConnector.connect rejected${code}: ${msg}`);
    }
    statusEl().textContent = `connected: ${info.paymentAddress}`;
    log('connectWizz.result', info);
    return info;
  },

  detectOkx(): boolean { return okxConnector.detect(window); },
  async connectOkx() {
    const start = Date.now();
    while (Date.now() - start < 15_000) {
      if (okxConnector.detect(window)) break;
      await new Promise(r => setTimeout(r, 100));
    }
    if (!okxConnector.detect(window)) throw new Error('OKX provider not injected within 15s');
    statusEl().textContent = `connecting to okx…`;
    const info = await firstValueFrom(okxConnector.connect(Network.Mainnet));
    statusEl().textContent = `connected: ${info.paymentAddress}`;
    log('connectOkx.result', info);
    return info;
  },

  detectPhantom(): boolean { return phantomConnector.detect(window); },
  async connectPhantom() {
    const start = Date.now();
    while (Date.now() - start < 15_000) {
      if (phantomConnector.detect(window)) break;
      await new Promise(r => setTimeout(r, 100));
    }
    if (!phantomConnector.detect(window)) throw new Error('Phantom provider not injected within 15s');
    statusEl().textContent = `connecting to phantom…`;
    const info = await firstValueFrom(phantomConnector.connect(Network.Mainnet));
    statusEl().textContent = `connected: ${info.paymentAddress}`;
    log('connectPhantom.result', info);
    return info;
  },

  detectAlby(): boolean { return albyConnector.detect(window); },
  async connectAlby() {
    const start = Date.now();
    while (Date.now() - start < 15_000) {
      if (albyConnector.detect(window)) break;
      await new Promise(r => setTimeout(r, 100));
    }
    if (!albyConnector.detect(window)) throw new Error('Alby provider not injected within 15s');
    statusEl().textContent = `connecting to alby…`;
    const info = await firstValueFrom(albyConnector.connect(Network.Mainnet));
    statusEl().textContent = `connected: ${info.paymentAddress}`;
    log('connectAlby.result', info);
    return info;
  },
};

// Tiny sanity tag for the spec to confirm the bundle loaded.
(window as unknown as { ordpoolSdkHarnessReady: true }).ordpoolSdkHarnessReady = true;
// Poll once for diagnostic status, but don't block module load.
waitForXverseProvider(1_000).then(detected => {
  statusEl().textContent = `harness ready — Xverse detected: ${detected}`;
});



function hexToBytes(s: string): Uint8Array {
  const clean = s.startsWith('0x') ? s.slice(2) : s;
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}
function bytesToHex(b: Uint8Array): string {
  let out = '';
  for (let i = 0; i < b.length; i++) out += b[i].toString(16).padStart(2, '0');
  return out;
}

/**
 * Compute the real txid from a finalized wire-tx hex. Used by the
 * broadcast-callback shim so any signer code that branches on the
 * returned txid sees the actual value instead of a stub. The spec's
 * later `postTx` against electrs broadcasts the same bytes and gets
 * the same txid back, so the harness and the chain agree.
 *
 * Scure's `Transaction.fromRaw(bytes, opts)` strips witness data for
 * txid computation per BIP-141 (txid = hash256 of non-witness
 * serialization, little-endian hex). `.id` is exactly that.
 *
 * `allowUnknownOutputs: true` makes the parser tolerant of OP_RETURNs
 * and other non-standard scripts the SDK may emit in future operations
 * (alkanes, runes etch, etc.); without it scure rejects them on parse.
 */
function computeTxidFromHex(txHex: string): string {
  return Transaction.fromRaw(hexToBytes(txHex), { allowUnknownOutputs: true }).id;
}

/**
 * Compute the expected txid from a PSBT's unsigned non-witness bytes.
 * Used by the operation dispatchers to pin "wallet didn't tamper with
 * the non-witness PSBT" — see RunOperationMintResult.expectedTxid.
 *
 * Strategy: parse the PSBT into a scure Transaction, serialize as the
 * unsigned wire form (no witness), then take its txid. SegWit txid is
 * witness-independent (BIP-141), so the unsigned form and the
 * finalized signed form share the same txid as long as the
 * non-witness bytes are identical.
 *
 * `allowUnknownOutputs: true` matches buildCat21BuyOfferPsbt's lenient
 * mode for future SDK operations that may emit non-standard scripts.
 */
function expectedTxidFromUnsignedPsbt(psbtBytes: Uint8Array): string {
  // scure's `.unsignedTx` returns the BIP-141 non-witness serialization
  // (version || inputs || outputs || locktime, no witness marker/flag/
  // data). For SegWit, the txid is sha256(sha256(this serialization))
  // reversed to little-endian — wallet-side signing only adds witness
  // bytes, which don't enter the txid. We compute hash256 directly
  // because scure's `.id` getter throws "Transaction is not finalized"
  // on unfinalized inputs (the partialSig/finalScriptWitness fields
  // are empty before signing). The unsigned-tx bytes themselves are
  // valid; we just hash them ourselves.
  const tx = Transaction.fromPSBT(psbtBytes, { allowUnknownOutputs: true });
  const h1 = sha256(tx.unsignedTx);
  const h2 = sha256(h1);
  // Bitcoin txids are little-endian hex of double-sha256.
  const reversed = new Uint8Array(h2.length);
  for (let i = 0; i < h2.length; i++) reversed[i] = h2[h2.length - 1 - i];
  return bytesToHex(reversed);
}

/**
 * Derive the bcrt1q (BIP-84) + bcrt1p (BIP-86) addresses from the
 * compressed pubkey Unisat exposes via connectUnisat. Used by the
 * mint-roundtrip spec: Unisat itself only ships mainnet/signet/
 * testnet, but BIP-84/86 keys are network-agnostic — the underlying
 * script hash is identical, only the bech32 HRP differs. By feeding
 * Unisat's signPsbt a regtest-encoded PSBT (whose input script
 * bytes are byte-for-byte equal to the mainnet equivalent), the
 * wallet's `formatOptionsToSignInputs` matches the script-derived
 * address against `this.address` AS DECODED WITH ITS OWN
 * networkType (mainnet) — and they match, because the hash is
 * the same. Wallet signs. We broadcast via local electrs.
 */
/**
 * SCOPE: `ordinalsAddress` here is SYNTHETIC. Both addresses come from the ONE
 * payment public key passed in, so the taproot address is p2tr over the payment
 * key, not any address the wallet derives for ordinals.
 *
 * That is fine for what these specs prove, which is that a wallet signs the
 * PSBT and the cat lands at the recipient the builder named. It is NOT a
 * user-shaped mint: a user pays postage to an address their wallet watches.
 * For a single-address wallet (Unisat, Wizz: one address for both payments and
 * ordinals) that is the P2WPKH; for a two-address wallet it is the wallet's own
 * ordinals address. Neither is what this returns.
 *
 * So do not read a green mint spec here as "this wallet can mint a cat a user
 * will see in it". Consumer-side cells cover the user-shaped mint.
 */
function deriveRegtestAddresses(paymentPublicKeyHex: string) {
  const pubkey = hexToBytes(paymentPublicKeyHex);
  const regtest = toScureNetwork(Network.Regtest);
  const payment = p2wpkh(pubkey, regtest);
  // Taproot ordinals address from the same compressed pubkey:
  // x-only is the 32 bytes after the parity prefix.
  const xonly = pubkey.slice(1, 33);
  const ordinals = p2tr(xonly, undefined, regtest);
  return {
    paymentAddress: payment.address!,
    ordinalsAddress: ordinals.address!,
  };
};

/**
 * Build a CAT-21 mint PSBT via the SDK and have Unisat sign it
 * with `autoFinalized: true` so we get a broadcast-ready raw tx
 * hex back. The spec broadcasts via local electrs (same reason as
 * Xverse: Unisat's pushPsbt hits the wallet's vendor backend, not
 * our regtest electrs).
 *
 * Unisat itself runs on mainnet; the cross-network trick works
 * because P2WPKH script bytes are HRP-independent. See
 * deriveRegtestAddresses comment for the full reasoning.
 */


/**
 * Build a CAT-21 mint PSBT via the SDK and have Leather sign it
 * with `broadcast: false` (Leather's only sign-only option — it
 * returns the signed PSBT hex). The spec broadcasts via local
 * electrs from the postTx call (per the "WE broadcast" convention).
 *
 * Leather's getAddresses returns the BIP-84 / BIP-86 derivations
 * directly on mainnet — no cross-network trick needed; we just
 * pass `network: 'devnet'` (Leather's equivalent of regtest) to
 * keep its UI from rejecting our bcrt1 addresses.
 */

/**
 * Cat21 Wallet mint — same Bitcoin signPsbt RPC shape as Leather
 * (Cat21 Wallet is forked from Leather). The wallet signs the PSBT
 * and hands the signed bytes back; we finalize via scure and
 * broadcast via input.broadcast (WE broadcast convention).
 *
 * Uses the cross-network-keys trick: Cat21 Wallet is mainnet-only
 * by ADR-7, so we tell it `network: 'mainnet'` while passing a
 * regtest-encoded PSBT. The P2WPKH script hash is HRP-agnostic so
 * the wallet's "is this my address?" check matches against its
 * mainnet bc1q derivation and signing succeeds.
 */

/**
 * Wizz mint: signPsbt(hex, {autoFinalized:false}) — same shape as
 * Unisat (Wizz is a Unisat fork). Cross-network-keys trick: Wizz
 * itself runs on mainnet but its script-hash matching is HRP-
 * independent, so a regtest-encoded PSBT signs cleanly.
 */

/**
 * OKX mint: window.okxwallet.bitcoin.signPsbt(hex, {autoFinalized:
 * false}) — same shape as Unisat. Cross-network-keys trick applies
 * the same way; OKX's signPsbt matches the script bytes against
 * the wallet's own (mainnet) address.
 */

/**
 * Phantom mint: window.phantom.bitcoin.request({method:"btc_signPSBT",
 * params:[Uint8Array, {inputsToSign, finalize:false}]}) → Uint8Array.
 * Dual-address contract; we mint with the BIP-84 P2WPKH payment input
 * to the BIP-86 P2TR recipient. Phantom only ships mainnet so the
 * cross-network-keys trick applies as with the other single-address
 * wallets.
 */

/**
 * Shared inscribe orchestrator entry. All wallet-specific inscribe
 * harness methods call this first to get the unsigned commit PSBT
 * + the already-signed reveal hex + the ephemeral key, then they
 * only differ in how they ask the wallet to sign the commit's
 * input 0.
 */
function orchestrateInscribe(input: InscribeRequest): {
  commitPsbt: Uint8Array;
  revealHex: string;
  commitTxid: string;
  revealTxid: string;
  ephemeralPrivKeyHex: string;
  ephemeralPubkeyXonlyHex: string;
} {
  const paymentPubkey = hexToBytes(input.paymentPublicKey);
  const body = hexToBytes(input.bodyHex);
  const txnOutput: TxnOutput = {
    txid:  input.utxo.txid,
    vout:  input.utxo.vout,
    value: input.utxo.value,
    status: { confirmed: true },
  };
  const r = createInscribeTransactions({
    paymentOutput: txnOutput,
    paymentPublicKey: paymentPubkey,
    paymentAddress: input.paymentAddress,
    recipientAddress: input.recipientAddress,
    body,
    contentType: input.contentType,
    feeRatePerVbyte: input.feeRatePerVbyte,
    network: Network.Regtest,
  });
  return {
    commitPsbt: r.commitPsbt,
    revealHex: r.revealHex,
    commitTxid: r.commitTxid,
    revealTxid: r.revealTxid,
    ephemeralPrivKeyHex: bytesToHex(r.ephemeral.privKey),
    ephemeralPubkeyXonlyHex: bytesToHex(r.ephemeral.pubkeyXonly),
  };
}







/* ──────────────────────────  runOperation  ────────────────────────── */

/**
 * Wallets that natively support a regtest network argument on their
 * sign RPC: Xverse (sats-connect `Regtest`), Cat21 Wallet (forked
 * from Leather with `'regtest'` added), Alby (network-agnostic
 * Taproot signing through its SW handler). Every other wallet binary
 * is mainnet-only and we lie about the network to make them sign
 * regtest-encoded PSBT bytes (the script bytes are HRP-independent
 * so the wallet's "is this my address?" check passes against its
 * mainnet view of the same key).
 */
/**
 * Turn the page-boundary wallet type back into the enum.
 *
 * `page.evaluate` serialises an enum to its string value, so every
 * RunOperation input declares `walletType` as `${KnownOrdinalWalletType}`.
 * This is the one place that converts it back, and it REJECTS an unknown
 * string instead of asserting: a typo in a spec then fails here naming the
 * offending value, rather than several frames deeper in a connector lookup
 * that reports only "no signer".
 */
function asWalletType(t: `${KnownOrdinalWalletType}`): KnownOrdinalWalletType {
  const known = Object.values(KnownOrdinalWalletType) as string[];
  if (!known.includes(t)) throw new Error(`unknown wallet type from the spec: ${t}`);
  return t as KnownOrdinalWalletType;
}

function signerNetworkFor(walletType: KnownOrdinalWalletType): Network {
  switch (walletType) {
    case KnownOrdinalWalletType.xverse:
    case KnownOrdinalWalletType.cat21wallet:
    case KnownOrdinalWalletType.alby:
      return Network.Regtest;
    default:
      return Network.Mainnet;
  }
}

/**
 * Wallet-side `paymentAddress` translation. The PSBT itself always
 * encodes regtest semantics (bcrt1q / bcrt1p funding addresses);
 * mainnet-only wallets that validate `toSignInputs[i].address`
 * against their own address set need to see the equivalent mainnet
 * address — which is structurally the same key, just with the
 * mainnet HRP. We derive it here once per call.
 */
function walletSidePaymentAddressFor(
  walletType: KnownOrdinalWalletType,
  paymentAddress: string,
  paymentPublicKey: Uint8Array,
): string {
  switch (walletType) {
    case KnownOrdinalWalletType.xverse:
    case KnownOrdinalWalletType.cat21wallet:
    case KnownOrdinalWalletType.alby:
      // Regtest-native wallets see the bcrt1* address as-is.
      return paymentAddress;
    default: {
      // Mainnet-only wallets validate toSignInputs[i].address against
      // their own address set, so we hand them the mainnet address of
      // the SAME script type as the regtest funding address — matched by
      // the funding address prefix. Taproot funding (bcrt1p: OKX default,
      // Unisat in P2TR mode) → mainnet bc1p; BIP-84 SegWit funding
      // (bcrt1q) → mainnet bc1q.
      const isTaproot =
        paymentAddress.startsWith('bcrt1p') ||
        paymentAddress.startsWith('tb1p') ||
        paymentAddress.startsWith('bc1p');
      if (isTaproot) {
        const xonly =
          paymentPublicKey.length === 33 ? paymentPublicKey.slice(1, 33) : paymentPublicKey;
        return p2tr(xonly, undefined, toScureNetwork(Network.Mainnet)).address!;
      }
      return p2wpkh(paymentPublicKey, toScureNetwork(Network.Mainnet)).address!;
    }
  }
}

/**
 * Sign-message roundtrip driver. Calls the wallet's real `signMessage`
 * provider RPC via the SDK signer, then verifies the returned BIP-322
 * signature with `verifyBip322Signature` — the exact check
 * `WalletService.signMessage` runs. `address` is the mainnet-view ordinals
 * address from connect (what the wallet signs under); no regtest shim, since
 * message signing never touches the chain.
 */
async function signMessage(input: { walletType: KnownOrdinalWalletType; address: string; message: string }) {
  const signer = findSignerOrThrow(input.walletType);
  const result = await firstValueFrom(signer.signMessage({
    address: input.address,
    message: input.message,
    network: Network.Mainnet,
  }));
  const verify = verifyBip322Signature({
    address: input.address,
    message: input.message,
    signatureBase64: result.signature,
  });
  return {
    signature: result.signature,
    verified: verify.ok === true,
    reason: verify.ok === true ? null : verify.reason,
  };
};

async function runOperation(input: RunOperationMintInput): Promise<RunOperationMintResult>;
async function runOperation(input: RunOperationInscribeInput): Promise<RunOperationInscribeResult>;
async function runOperation(input: RunOperationInscribeChildInput): Promise<RunOperationInscribeChildResult>;
async function runOperation(input: RunOperationTransferInput): Promise<RunOperationTransferResult>;
async function runOperation(input: RunOperationCreateOfferInput): Promise<RunOperationCreateOfferResult>;
async function runOperation(input: RunOperationAcceptOfferInput): Promise<RunOperationAcceptOfferResult>;
async function runOperation(input: RunOperationInput): Promise<RunOperationResult>;
async function runOperation(input: RunOperationInput): Promise<RunOperationResult> {
  if (input.walletType === KnownOrdinalWalletType.phantom) {
    throw new Error(
      'runOperation: Phantom v26.x SW lacks btc_* handlers; the connect step fails before any sign happens. Specs assert connect rejection.',
    );
  }

  // Transfer / createOffer / acceptOffer paths do NOT carry the legacy
  // RunOperationFundingInput fields (paymentPublicKey, etc.) — those
  // are mint+inscribe-only. The new operations carry their own
  // structured inputs. Branch before the shared paymentPublicKey decode.
  if (input.kind === 'transfer') {
    return await runTransferOperation(input);
  }
  if (input.kind === 'createOffer') {
    return await runCreateOfferOperation(input);
  }
  if (input.kind === 'acceptOffer') {
    return await runAcceptOfferOperation(input);
  }

  const paymentPubkey = hexToBytes(input.paymentPublicKey);
  const signer = findSignerOrThrow(asWalletType(input.walletType));
  const sNetwork = signerNetworkFor(asWalletType(input.walletType));
  const walletPaymentAddress = walletSidePaymentAddressFor(
    asWalletType(input.walletType),
    input.paymentAddress,
    paymentPubkey,
  );

  if (input.kind === 'mint') {
    const txnOutput: TxnOutput = {
      txid:  input.utxo.txid,
      vout:  input.utxo.vout,
      value: input.utxo.value,
      // Every funding coin a spec hands in was mined by the regtest bootstrap
      // before the operation runs, the same shape mint.core builds for its own
      // funding input.
      status: { confirmed: true },
    };
    const built = createTransaction(
      asWalletType(input.walletType),
      input.recipientAddress,
      txnOutput,
      paymentPubkey,
      input.paymentAddress,
      BigInt(input.feeSats),
      /* isSimulation = */ false,
      Network.Regtest,
    );
    const psbtBytes = built.tx.toPSBT(0);

    let capturedTxHex: string | undefined;
    await firstValueFrom(signer.signSingleFundingInput({
      psbtBytes,
      paymentAddress: walletPaymentAddress,
      network: sNetwork,
      broadcast: (txHex: string) => {
        capturedTxHex = txHex;
        // Compute the REAL txid from the finalized wire-tx bytes — any
        // signer code that branches on the returned txid sees the
        // actual value, not a stub. The spec's subsequent `postTx`
        // against electrs broadcasts the same bytes and gets the same
        // txid back, so the harness and the chain agree.
        return of(computeTxidFromHex(txHex));
      },
    }));
    if (!capturedTxHex) {
      throw new Error('runOperation(mint): signer never invoked the broadcast callback');
    }
    return {
      kind: 'mint',
      txHex: capturedTxHex,
      expectedTxid: expectedTxidFromUnsignedPsbt(psbtBytes),
    };
  }

  if (input.kind === 'inscribe-child') {
    const fundingOutput: TxnOutput = {
      txid:  input.utxo.txid,
      vout:  input.utxo.vout,
      value: input.utxo.value,
      status: { confirmed: true },
    };
    const built = createChildInscribeTransactions({
      paymentOutput: fundingOutput,
      paymentPublicKey: paymentPubkey,
      paymentAddress: input.paymentAddress,
      recipientAddress: input.recipientAddress,
      body: hexToBytes(input.bodyHex),
      contentType: input.contentType,
      feeRatePerVbyte: input.feeRatePerVbyte,
      parentInscriptionId: input.parentInscriptionId,
      parentUtxo: {
        utxo: {
          txid:  input.parentUtxo.txid,
          vout:  input.parentUtxo.vout,
          value: input.parentUtxo.value,
          scriptPubKey:   hexToBytes(input.parentUtxo.scriptPubKeyHex),
          tapInternalKey: hexToBytes(input.parentUtxo.tapInternalKeyHex),
        },
        returnAddress: input.parentReturnAddress,
      },
      network: Network.Regtest,
    });

    // 1) commit — funding input at paymentAddress, SIGHASH_ALL.
    // eslint-disable-next-line no-console
    console.log('[child] commit-sign-start');
    let capturedCommitHex: string | undefined;
    await firstValueFrom(signer.signSingleFundingInput({
      psbtBytes: built.commitPsbt,
      paymentAddress: walletPaymentAddress,
      network: sNetwork,
      broadcast: (txHex: string) => {
        capturedCommitHex = txHex;
        // eslint-disable-next-line no-console
        console.log('[child] commit-signed');
        return of(computeTxidFromHex(txHex));
      },
    }));
    if (!capturedCommitHex) {
      throw new Error('runOperation(inscribe-child): commit signer never invoked the broadcast callback');
    }

    // Optional reveal gate: a spec may require the commit popup to be fully
    // closed before the reveal sign fires. Xverse's modern signPsbt request
    // hangs (no popup, never resolves) if issued while a prior sign popup is
    // still closing; the spec arms __ordpoolRevealGate and opens it once it
    // has approved + closed the commit popup. Specs that don't arm it
    // proceed immediately (unchanged for the other wallets' child specs).
    const revealGate = (window as unknown as { __ordpoolRevealGate?: { wait: () => Promise<void> } }).__ordpoolRevealGate;
    if (revealGate) {
      await revealGate.wait();
    }

    // 2) reveal — the wallet signs input 0 (parent, P2TR key-path at the
    // ordinals address); input 1 (commit) is already finalized with the
    // ephemeral key. The parent's tapInternalKey is the wallet's MAINNET
    // BIP-86 ordinals key. Index-based signers (Leather family) derive
    // their signing key from the network arg, so they must sign with the
    // network whose BIP-86 key matches. BIP-84 payment keys are network-
    // invariant, BIP-86 taproot keys are not — so cat21wallet (regtest
    // signer network) needs an explicit mainnet override for the taproot
    // input, while leather already carries mainnet as its signer network.
    // Schnorr commits to script bytes, not the bech32 HRP, so the regtest
    // PSBT verifies against the mainnet-derived signature.
    const walletSignNetwork = input.walletType === KnownOrdinalWalletType.cat21wallet
      ? Network.Mainnet
      : sNetwork;
    // eslint-disable-next-line no-console
    console.log('[child] reveal-sign-start');
    let capturedRevealHex: string | undefined;
    try {
      await firstValueFrom(signer.signChildRevealParentInputs({
        psbtBytes: built.revealPsbtForWallet,
        finalizePsbtBytes: built.revealPsbt,
        ordinalsAddress: input.parentReturnAddress,
        ordinalsPublicKey: input.parentUtxo.tapInternalKeyHex,
        network: walletSignNetwork,
        broadcast: (txHex: string) => {
          capturedRevealHex = txHex;
          // eslint-disable-next-line no-console
          console.log('[child] reveal-signed');
          return of(computeTxidFromHex(txHex));
        },
      }));
    } catch (e) {
      const detail = typeof e === 'string'
        ? e
        : (e && (e as { message?: string }).message)
          ? (e as { message: string }).message
          : JSON.stringify(e, Object.getOwnPropertyNames((e as object) ?? {}));
      // eslint-disable-next-line no-console
      console.log('[child] reveal-sign-error: ' + detail);
      throw e;
    }
    if (!capturedRevealHex) {
      throw new Error('runOperation(inscribe-child): reveal signer never invoked the broadcast callback');
    }

    return {
      kind: 'inscribe-child',
      commitHex: capturedCommitHex,
      revealHex: capturedRevealHex,
      commitTxid: built.commitTxid,
      revealTxid: built.revealTxid,
      childInscriptionId: `${built.revealTxid}i0`,
      ephemeralPrivKeyHex: bytesToHex(built.ephemeral.privKey),
      ephemeralPubkeyXonlyHex: bytesToHex(built.ephemeral.pubkeyXonly),
    };
  }

  // inscribe
  const txnOutput: TxnOutput = {
    txid:  input.utxo.txid,
    vout:  input.utxo.vout,
    value: input.utxo.value,
    status: { confirmed: true },
  };
  const body = hexToBytes(input.bodyHex);
  const inscribed = createInscribeTransactions({
    paymentOutput: txnOutput,
    paymentPublicKey: paymentPubkey,
    paymentAddress: input.paymentAddress,
    recipientAddress: input.recipientAddress,
    body,
    contentType: input.contentType,
    feeRatePerVbyte: input.feeRatePerVbyte,
    network: Network.Regtest,
  });

  let capturedCommitHex: string | undefined;
  await firstValueFrom(signer.signSingleFundingInput({
    psbtBytes: inscribed.commitPsbt,
    paymentAddress: walletPaymentAddress,
    network: sNetwork,
    broadcast: (txHex: string) => {
      capturedCommitHex = txHex;
      return of(computeTxidFromHex(txHex));
    },
  }));
  if (!capturedCommitHex) {
    throw new Error('runOperation(inscribe): signer never invoked the broadcast callback');
  }

  return {
    kind: 'inscribe',
    commitHex: capturedCommitHex,
    revealHex: inscribed.revealHex,
    commitTxid: inscribed.commitTxid,
    revealTxid: inscribed.revealTxid,
    ephemeralPrivKeyHex: bytesToHex(inscribed.ephemeral.privKey),
    ephemeralPubkeyXonlyHex: bytesToHex(inscribed.ephemeral.pubkeyXonly),
  };
};

/* ──────────────  transfer / createOffer / acceptOffer  ────────────── */

/**
 * Build the unsigned transfer PSBT, dispatch `signer.signTransfer`,
 * and capture the finalized wire-tx hex via the broadcast callback.
 *
 * Topology pinned by `signTransfer`: input 0 = ordinalsAddress
 * (Taproot cat), inputs 1..N = paymentAddress (P2WPKH funding).
 * Each signed input commits SIGHASH_ALL across the whole tx, so
 * the `lockTime=21` marker AND the per-wallet RBF sequence are
 * cryptographically locked.
 */
async function runTransferOperation(
  input: RunOperationTransferInput,
): Promise<RunOperationTransferResult> {
  const signer = findSignerOrThrow(asWalletType(input.walletType));
  const built = buildCat21TransferPsbt({
    walletType: asWalletType(input.walletType),
    network: Network.Regtest,
    catUtxo: {
      txid:        input.catInput.txid,
      vout:        input.catInput.vout,
      value:       input.catInput.value,
      scriptPubKey: hexToBytes(input.catInput.scriptPubKeyHex),
      tapInternalKey: hexToBytes(input.catInput.tapInternalKeyHex),
    },
    fundingInputs: input.fundingInputs.map(f => ({
      txid:        f.txid,
      vout:        f.vout,
      value:       f.value,
      scriptPubKey: hexToBytes(f.scriptPubKeyHex),
    })),
    destinations: {
      recipientAddress:    input.recipientAddress,
      senderChangeAddress: input.senderChangeAddress,
    },
    feeSats: input.feeSats,
  });

  log('transfer.psbt-built', {
    bytes: built.psbt.byteLength,
    fundingInputCount: input.fundingInputs.length,
    fee: input.feeSats,
  });

  // Cat21 Wallet inherits Leather's keychain. For BIP-84 P2WPKH the
  // wallet derives the same private key regardless of the signPsbt
  // `network` argument (the mint roundtrip's regtest path proves this).
  // For BIP-86 Taproot the wallet's derivation differs by network on
  // the shipping binary, so signing the Taproot cat at input 0 with
  // `network: 'regtest'` produces a signature that doesn't verify
  // against our PSBT's tapInternalKey (derived from the wallet's
  // MAINNET BIP-86 pubkey). Pass `network: 'mainnet'` for cat21wallet
  // so the wallet picks the matching mainnet BIP-86 key on input 0.
  // Schnorr commits to script bytes, not bech32 HRP — the regtest
  // PSBT bytes verify against the mainnet-derived signature.
  const walletSignNetwork = input.walletType === KnownOrdinalWalletType.cat21wallet
    ? Network.Mainnet
    : Network.Regtest;

  let capturedTxHex: string | undefined;
  await firstValueFrom(signer.signTransfer({
    psbtBytes:         built.psbt,
    ordinalsAddress:   input.ordinalsAddress,
    paymentAddress:    input.paymentAddress,
    fundingInputCount: input.fundingInputs.length,
    network:           walletSignNetwork,
    broadcast: (txHex: string) => {
      capturedTxHex = txHex;
      return of(computeTxidFromHex(txHex));
    },
  }));
  if (!capturedTxHex) {
    throw new Error('runOperation(transfer): signer never invoked the broadcast callback');
  }
  return {
    kind: 'transfer',
    txHex: capturedTxHex,
    expectedTxid: expectedTxidFromUnsignedPsbt(built.psbt),
  };
}

/**
 * Build the unsigned buy-offer PSBT (wallet is the BUYER), dispatch
 * `signer.signOfferCreatePsbt`, return the partial-sig PSBT bytes.
 *
 * `signOfferCreatePsbt` signs inputs 1..N at paymentAddress only —
 * input 0 (the seller's cat) stays unsigned so the seller can sign
 * it later. The signer's promise resolves with the signed PSBT bytes
 * directly; there is no broadcast on this path.
 */
async function runCreateOfferOperation(
  input: RunOperationCreateOfferInput,
): Promise<RunOperationCreateOfferResult> {
  const signer = findSignerOrThrow(asWalletType(input.walletType));
  const built = buildCat21BuyOfferPsbt({
    walletType: asWalletType(input.walletType),
    network:    Network.Regtest,
    sellerInput: {
      txid:        input.sellerInput.txid,
      vout:        input.sellerInput.vout,
      value:       input.sellerInput.value,
      scriptPubKey: hexToBytes(input.sellerInput.scriptPubKeyHex),
    },
    buyerInputs: input.buyerInputs.map(b => ({
      txid:        b.txid,
      vout:        b.vout,
      value:       b.value,
      scriptPubKey: hexToBytes(b.scriptPubKeyHex),
    })),
    destinations: {
      buyerReceiveAddress:  input.buyerReceiveAddress,
      sellerPaymentAddress: input.sellerPaymentAddress,
      buyerChangeAddress:   input.buyerChangeAddress,
    },
    priceSats: input.priceSats,
    feeSats:   input.feeSats,
  });

  log('createOffer.psbt-built', {
    bytes: built.psbt.byteLength,
    buyerInputCount: input.buyerInputs.length,
    price: input.priceSats,
    fee: input.feeSats,
  });

  // Same network-uniform-keys reasoning as `runTransferOperation`.
  // BIP-84 funding inputs sign correctly under any network argument,
  // but we keep the cat21wallet path uniform with the other operations
  // for predictability.
  const walletSignNetwork = input.walletType === KnownOrdinalWalletType.cat21wallet
    ? Network.Mainnet
    : Network.Regtest;
  const signedPsbt = await firstValueFrom(signer.signOfferCreatePsbt({
    psbtBytes:         built.psbt,
    paymentAddress:    input.paymentAddress,
    fundingInputCount: input.buyerInputs.length,
    network:           walletSignNetwork,
  }));
  return {
    kind: 'createOffer',
    signedPsbtHex: bytesToHex(signedPsbt),
    expectedTxid: expectedTxidFromUnsignedPsbt(built.psbt),
  };
}

/**
 * Accept a buyer-pre-signed buy-offer PSBT (wallet is the SELLER).
 *
 * `signOfferAccept` signs ONLY input 0 (the seller's cat UTXO at
 * ordinalsAddress) and finalizes the now-complete PSBT. Captures
 * the wire-tx via the broadcast callback; the spec broadcasts via
 * local electrs.
 */
async function runAcceptOfferOperation(
  input: RunOperationAcceptOfferInput,
): Promise<RunOperationAcceptOfferResult> {
  const signer = findSignerOrThrow(asWalletType(input.walletType));
  const psbtBytes = hexToBytes(input.psbtHex);

  // Same network-uniform-keys reasoning as `runTransferOperation`:
  // the wallet's BIP-86 ordinals key differs by network argument, so
  // for cat21wallet pass `network: 'mainnet'` so the wallet selects
  // the same key our PSBT's tapInternalKey was derived from.
  const walletSignNetwork = input.walletType === KnownOrdinalWalletType.cat21wallet
    ? Network.Mainnet
    : Network.Regtest;

  let capturedTxHex: string | undefined;
  await firstValueFrom(signer.signOfferAccept({
    psbtBytes,
    ordinalsAddress: input.ordinalsAddress,
    ordinalsPublicKey: input.ordinalsPublicKey,
    network:         walletSignNetwork,
    broadcast: (txHex: string) => {
      capturedTxHex = txHex;
      return of(computeTxidFromHex(txHex));
    },
  }));
  if (!capturedTxHex) {
    throw new Error('runOperation(acceptOffer): signer never invoked the broadcast callback');
  }
  return {
    kind: 'acceptOffer',
    txHex: capturedTxHex,
    expectedTxid: expectedTxidFromUnsignedPsbt(psbtBytes),
  };
}
