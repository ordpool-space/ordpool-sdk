import { acceptOffer as acceptOfferCore, AcceptOfferCoreParams, readOfferCatUtxo } from '../cat21-core/accept-offer.core.js';
import { catUtxoAwareFailure, offerAcceptRefusal, type CatUtxoContent, type CatUtxoContentPort, type CatUtxoRefusal } from '../cat21-core/cat-utxo-content.js';
import { BroadcastOutcome } from '../cat21-core/ports.js';
import { CatOutpoint } from '../cat21-share/cat-outpoint.js';
import { Network } from '../network.js';
import { PaymentAddress } from '../wallet/address-types.js';
import { walletIdentity } from '../wallet/wallet-identity.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { Cat21BuyOfferPreview, previewCat21BuyOffer, validateCat21BuyOfferPsbt } from './cat21-offer.helper.js';
import { Cat21OfferValidation } from './cat21-offer.types.js';
import { decodePastedPsbt } from './decode-pasted-psbt.js';
import { errorMessage } from '../wallet/wallet-error.js';
import { TxFailurePatch, TxFailureSnapshotFields, NO_TX_FAILURE, offerUnreadableFailure, sendFailure } from '../cat21-broadcast/tx-failure-message.js';
import { sameInput } from '../cat21-core/orchestrator-support.js';

/**
 * FRAMEWORK-AGNOSTIC seller-side accept-offer API. Plain class.
 * The seller pastes a buyer-built buy-offer PSBT; the orchestrator decodes it,
 * validates against the seller's intent (right cat / price floor / payout
 * address / sniping-proof shape) via the shared `validateCat21BuyOfferPsbt`,
 * then on `acceptOffer()` signs the seller's cat input 0 and broadcasts by
 * delegating to `accept-offer.core`'s `acceptOffer` (no duplication). There is
 * NO coin selection here — the buyer already funded the offer. State ships
 * through a plain `subscribe(listener)` callback.
 */

export type AcceptOfferOrchestratorState =
  | 'idle' | 'parsed' | 'invalid' | 'accepting' | 'success' | 'error';

export interface AcceptOfferWalletContext {
  type: KnownOrdinalWalletType;
  /** Seller's ordinals identity — the cat at input 0 belongs to it. */
  ordinalsAddress: string;
  /** Seller's ordinals pubkey hex (input 0's taproot internal key). */
  ordinalsPublicKey: string;
}

export interface AcceptOfferOrchestratorDeps {
  broadcast(signedTxHex: string): Promise<BroadcastOutcome>;
  /**
   * Reads the cat UTXO before the seller signs. ord's accept rule applies to
   * it (`offerAcceptRefusal`): unknown content, runes, nothing on it, or
   * anything not named in `setExpectedInscriptionIds` is refused
   * (`CatUtxoRefusedError`). `UtxoContentScanner` implements it.
   */
  catUtxoContent: CatUtxoContentPort;
  network: Network;
}

/** The seller's decoded + validated view of a pasted offer, shown pre-sign. */
export interface AcceptOfferPreview {
  psbtBytes: Uint8Array;
  /** Cat being sold — sat 0 of this UTXO is the cat sat. */
  catUtxo: CatOutpoint;
  /** Buyer's payout — sats arriving at the seller's address. */
  pricePaidSats: number;
  /** The value of output 0, where the cat lands for the buyer (`Cat21OfferValidationResult.postageSats`). */
  postageSats: number;
  /** The seller input's value, which output 1 pays back to the seller with the price. */
  sellerInputValueSats: number;
}

export interface AcceptOfferSnapshot extends TxFailureSnapshotFields {
  state: AcceptOfferOrchestratorState;
  pastedOffer: string | null;
  floorPriceSats: number | null;
  expectedCatUtxo: CatOutpoint | null;
  /**
   * ord's repeatable `--inscription`: every cat and ord inscription the seller
   * hands over (`setExpectedInscriptionIds`). Null until set; `acceptOffer()`
   * refuses to start without it.
   */
  expectedInscriptionIds: readonly string[] | null;
  expectedSellerPaymentAddress: PaymentAddress | null;
  preview: AcceptOfferPreview | null;
  /**
   * What the pasted offer says, read without a wallet (`previewCat21BuyOffer`):
   * the price to show before the seller connects. Set only while `state` is
   * `idle` because the cat, payment address or floor is still missing; once
   * those are set the validator decides and `preview` carries the price.
   * UNVERIFIED: a page labels it as the offer's claim, never as a checked one.
   */
  unverifiedPreview: Cat21BuyOfferPreview | null;
  validationResult: Cat21OfferValidation | null;
  /**
   * Everything on the seller's UTXO, wherever on it each sits
   * (`readOfferCatUtxo`): the list the seller names. Read once the offer is
   * `parsed`; null until the read lands. A UTXO ord's accept refuses before
   * looking at names (unknown content, runes, nothing on it) ends in
   * `state: 'error'` with `failureCode: 'cat-utxo-refused'`.
   */
  catUtxoContent: CatUtxoContent | null;
  /**
   * ord's accept rule applied to `catUtxoContent` and
   * `expectedInscriptionIds` (`offerAcceptRefusal`), so a page shows a
   * missing, unexpected or repeated name before the click and an agent reads
   * the same reason and ids. Null while either input is missing and when the
   * names match. `acceptOffer()` applies the same rule again on a fresh read.
   */
  acceptRefusal: CatUtxoRefusal | null;
  successTxId: string | null;
  channel: BroadcastOutcome['channel'] | null;
}

/**
 * Maximum acceptable paste size in bytes. PSBTs above this are rejected before
 * decoding to prevent OOM / tab-crash via a malicious `?offer=…` link. A real
 * CAT-21 buy-offer is <1 KB on chain; 256 KiB is generous headroom.
 */
const MAX_PASTED_OFFER_BYTES = 256 * 1024;

export class Cat21AcceptOfferOrchestrator {
  static readonly MAX_PASTED_OFFER_BYTES = MAX_PASTED_OFFER_BYTES;

  private wallet: AcceptOfferWalletContext | null = null;
  /** Full identity, not one address: see `walletIdentity`. */
  private lastWalletIdentity: string | null = null;
  private humanUiOptOut = false;
  /** Increments per cat UTXO read; a read whose number is no longer current is dropped. */
  private readSeq = 0;
  private snap: AcceptOfferSnapshot = {
    state: 'idle',
    pastedOffer: null,
    floorPriceSats: null,
    expectedCatUtxo: null,
    expectedInscriptionIds: null,
    expectedSellerPaymentAddress: null,
    preview: null,
    unverifiedPreview: null,
    validationResult: null,
    catUtxoContent: null,
    acceptRefusal: null,
    errorMessage: null,
    userMessage: null,
    failureCode: null,
    successTxId: null,
    channel: null,
  };
  private readonly listeners = new Set<(s: AcceptOfferSnapshot) => void>();

  constructor(private readonly deps: AcceptOfferOrchestratorDeps) {}

  getSnapshot(): AcceptOfferSnapshot {
    return this.snap;
  }

  subscribe(listener: (s: AcceptOfferSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.snap);
    return () => this.listeners.delete(listener);
  }

  /**
   * Connect / swap the seller wallet. Auto-resets the form on a wallet change.
   *
   * Identity is the FULL context, not one address. Two wallets restored from
   * one seed report the SAME ordinals address with a different `type` and a
   * different `ordinalsPublicKey`, and that pubkey is the taproot internal key
   * for input 0 — the input that hands over the cat. Comparing the address
   * alone would keep the previous wallet's expected cat, payout address and
   * floor in the form while a DIFFERENT wallet is asked to sign the accept.
   */
  setWallet(wallet: AcceptOfferWalletContext | null): void {
    this.wallet = wallet;
    const identity = wallet ? walletIdentity(wallet) : null;
    if (!wallet) {
      if (this.lastWalletIdentity !== null) this.resetFormFields();
      this.lastWalletIdentity = null;
      return;
    }
    if (this.lastWalletIdentity === null || this.lastWalletIdentity === identity) {
      this.lastWalletIdentity = identity;
      return;
    }
    this.lastWalletIdentity = identity;
    this.resetFormFields();
  }

  /**
   * Decode + validate the pasted offer. Pure transition — no wallet calls.
   * Safe to call repeatedly as the user edits. Stays `idle` until the expected
   * cat, seller payout address, AND floor are all set (without them any offer
   * could redirect payment / pass a 1-sat price).
   */
  setPastedOffer(paste: string | null): void {
    const trimmed = paste && paste.trim() ? paste.trim() : null;
    if (trimmed === this.snap.pastedOffer) return;
    if (!trimmed) {
      this.patch({ pastedOffer: null, preview: null, unverifiedPreview: null, validationResult: null, state: 'idle' });
      return;
    }
    if (trimmed.length > MAX_PASTED_OFFER_BYTES) {
      const msg = `Pasted offer too large: ${trimmed.length} bytes > ${MAX_PASTED_OFFER_BYTES} cap`;
      this.patch({
        pastedOffer: trimmed, ...offerUnreadableFailure(msg), preview: null, unverifiedPreview: null, state: 'invalid',
        validationResult: { ok: false, reason: 'malformed-offer-psbt', detail: msg },
      });
      return;
    }
    this.patch({ pastedOffer: trimmed });
    this.revalidate();
  }

  setFloorPriceSats(sats: number): void {
    if (!Number.isFinite(sats) || sats < 0 || Math.floor(sats) === this.snap.floorPriceSats) return;
    this.patch({ floorPriceSats: Math.floor(sats) });
    this.revalidate();
  }

  /**
   * Human-UI opt-out for the floor safety-net: floor stays 0 across resets (the
   * seller reads `pricePaidSats` in the summary before signing — the human is
   * the check). Bot / headless consumers must NOT call this; they set an
   * explicit floor per-run so a forgotten value can't pass a 1-sat offer.
   */
  disableFloorGate(): void {
    this.humanUiOptOut = true;
    this.patch({ floorPriceSats: 0 });
    this.revalidate();
  }

  setExpectedCatUtxo(utxo: CatOutpoint | null): void {
    if (sameInput(utxo, this.snap.expectedCatUtxo)) return;
    this.patch({ expectedCatUtxo: utxo });
    this.revalidate();
  }

  /**
   * Name everything the seller hands over (ord's repeatable `--inscription`):
   * the id of every cat, bonus cats included, and every ord inscription on
   * the seller's UTXO. Usually the ids of `catUtxoContent.assets` the seller
   * confirmed, through `canonicalInscriptionIds`: a lockTime-21 reveal is a
   * cat and an ord inscription under one id, which is one name, and a name
   * passed twice is refused as ord refuses it. Null clears it.
   */
  setExpectedInscriptionIds(ids: readonly string[] | null): void {
    const current = this.snap.expectedInscriptionIds;
    if (ids === current || (ids && current && ids.length === current.length && ids.every((id, i) => id === current[i]))) return;
    const expectedInscriptionIds = ids ? [...ids] : null;
    this.patch({ expectedInscriptionIds, acceptRefusal: acceptRefusalOf(this.snap.catUtxoContent, expectedInscriptionIds) });
  }

  /**
   * Set the address the seller expects the payment output (output 1) at.
   * Branded `PaymentAddress` (SDK HARD RULE "Never derive a payment address
   * from an on-chain lookup"): pass a value from the connected wallet or the
   * URL permalink, never from an ord / electrs ownership query.
   */
  setExpectedSellerPaymentAddress(address: PaymentAddress | null): void {
    if (address === this.snap.expectedSellerPaymentAddress) return;
    this.patch({ expectedSellerPaymentAddress: address });
    this.revalidate();
  }

  /**
   * Sign the seller's cat input 0 and broadcast. Delegates to
   * `accept-offer.core`'s `acceptOffer` (validate → sign → broadcast), which
   * re-validates and refuses to sign a mismatched offer. Requires a validated
   * paste (`state === 'parsed'`) and a connected wallet.
   */
  async acceptOffer(
    promptForSignedPsbt?: (unsigned: { base64: string; hex: string }) => Promise<string>,
  ): Promise<BroadcastOutcome> {
    const wallet = this.wallet;
    const preview = this.snap.preview;
    const expectedCat = this.snap.expectedCatUtxo;
    const expectedIds = this.snap.expectedInscriptionIds;
    const expectedAddr = this.snap.expectedSellerPaymentAddress;
    const floor = this.snap.floorPriceSats;
    if (!wallet) throw new Error('No wallet connected');
    if (!preview || this.snap.state !== 'parsed') throw new Error('No validated offer to accept');
    if (!expectedCat || !expectedIds || !expectedAddr || floor === null) throw new Error('Offer form incomplete');

    this.patch({ state: 'accepting', ...NO_TX_FAILURE, successTxId: null, channel: null });
    try {
      const params: AcceptOfferCoreParams = {
        walletType: wallet.type,
        network: this.deps.network,
        ordinalsAddress: wallet.ordinalsAddress,
        ordinalsPublicKey: wallet.ordinalsPublicKey,
        offerPsbt: preview.psbtBytes,
        expectedSellerUtxo: { txid: expectedCat.txid, vout: expectedCat.vout },
        expectedInscriptionIds: expectedIds,
        floorPriceSats: floor,
        expectedSellerPaymentAddress: expectedAddr,
      };
      const outcome = await acceptOfferCore(params, {
        broadcast: { broadcast: (txHex) => this.deps.broadcast(txHex) },
        catUtxoContent: this.deps.catUtxoContent,
        promptForSignedPsbt,
      });
      this.patch({ state: 'success', successTxId: outcome.txid, channel: outcome.channel });
      return outcome;
    } catch (err) {
      this.patch({ state: 'error', ...catUtxoAwareFailure(err, sendFailure, errorMessage(err)) });
      throw err;
    }
  }

  /** Wipe paste + parse result + any prior outcome. Keeps the wallet connected. */
  reset(): void {
    this.resetFormFields();
  }

  // --- internals ----------------------------------------------------------

  private revalidate(): void {
    const paste = this.snap.pastedOffer;
    if (!paste) {
      this.patch({ preview: null, unverifiedPreview: null, validationResult: null, state: 'idle' });
      return;
    }
    let psbtBytes: Uint8Array;
    try {
      psbtBytes = decodePastedPsbt(paste);
    } catch (err) {
      const msg = errorMessage(err);
      this.patch({
        ...offerUnreadableFailure(msg), preview: null, unverifiedPreview: null, state: 'invalid',
        validationResult: { ok: false, reason: 'malformed-offer-psbt', detail: msg },
      });
      return;
    }

    const expectedCat = this.snap.expectedCatUtxo;
    const expectedAddr = this.snap.expectedSellerPaymentAddress;
    const floor = this.snap.floorPriceSats;
    if (!expectedCat || !expectedAddr || floor === null) {
      // Form incomplete: never run the validator (see setPastedOffer doc). Stay
      // idle, with what the offer claims for a page shown before connecting.
      const claim = previewCat21BuyOffer({ psbt: psbtBytes });
      this.patch({ state: 'idle', preview: null, unverifiedPreview: claim.ok ? claim : null });
      return;
    }

    let validation: Cat21OfferValidation;
    try {
      validation = validateCat21BuyOfferPsbt({
        psbt: psbtBytes,
        expectedSellerUtxo: expectedCat,
        floorPriceSats: floor,
        expectedSellerPaymentAddress: expectedAddr,
        network: this.deps.network,
      });
    } catch (err) {
      validation = { ok: false, reason: 'malformed-offer-psbt', detail: errorMessage(err) };
    }

    if (validation.ok) {
      this.patch({
        validationResult: validation,
        ...NO_TX_FAILURE,
        unverifiedPreview: null,
        preview: { psbtBytes, catUtxo: expectedCat, pricePaidSats: validation.pricePaidSats, postageSats: validation.postageSats, sellerInputValueSats: validation.sellerInputValueSats },
        catUtxoContent: null,
        acceptRefusal: null,
        state: 'parsed',
      });
      void this.readCatUtxo(expectedCat);
    } else {
      this.patch({ validationResult: validation, ...NO_TX_FAILURE, preview: null, unverifiedPreview: null, catUtxoContent: null, acceptRefusal: null, state: 'invalid' });
    }
  }

  /** Reads the seller's cat UTXO for the parsed offer; a newer revalidation supersedes it. */
  private async readCatUtxo(cat: CatOutpoint): Promise<void> {
    const seq = ++this.readSeq;
    try {
      // Lists the coin for the seller to name; the names are checked in
      // `acceptRefusal` and again by `acceptOffer()`.
      const content = await readOfferCatUtxo({ expectedSellerUtxo: cat, expectedInscriptionIds: null }, this.deps.catUtxoContent);
      if (seq !== this.readSeq || this.snap.state !== 'parsed') return;
      this.patch({ catUtxoContent: content, acceptRefusal: acceptRefusalOf(content, this.snap.expectedInscriptionIds) });
    } catch (err) {
      if (seq !== this.readSeq || this.snap.state !== 'parsed') return;
      this.patch({ catUtxoContent: null, acceptRefusal: null, state: 'error', ...catUtxoAwareFailure(err, sendFailure, errorMessage(err)) });
    }
  }

  private resetFormFields(): void {
    this.patch({
      pastedOffer: null,
      preview: null, unverifiedPreview: null,
      validationResult: null,
      catUtxoContent: null,
      acceptRefusal: null,
      // Reset floor to null so the "explicit floor required" gate fires again
      // on the next paste. Human-UI opt-out keeps 0 across resets.
      floorPriceSats: this.humanUiOptOut ? 0 : null,
      expectedCatUtxo: null,
      expectedInscriptionIds: null,
      expectedSellerPaymentAddress: null,
      // A wallet swap must not leave a prior accept's success/error/txid on the
      // snapshot under the new wallet; return to a clean idle.
      state: 'idle',
      ...NO_TX_FAILURE,
      successTxId: null,
      channel: null,
    });
  }

  /**
   * Every write goes through here. The failure fields are written together,
   * by the function that names the failure's kind (`TxFailurePatch`): a
   * pasted offer that cannot be read is `offer-unreadable`, a refused
   * signature or broadcast is read by `sendFailure`.
   */
  private patch(next: Omit<Partial<AcceptOfferSnapshot>, keyof TxFailureSnapshotFields> & TxFailurePatch): void {
    this.snap = { ...this.snap, ...next };
    for (const l of this.listeners) l(this.snap);
  }
}

/**
 * ord's accept rule for the snapshot: null until both the content and the
 * names are there. A name that is not an inscription id reads as no refusal
 * here; `acceptOffer()` throws on it.
 */
function acceptRefusalOf(content: CatUtxoContent | null, ids: readonly string[] | null): CatUtxoRefusal | null {
  if (!content || !ids) return null;
  try {
    return offerAcceptRefusal(content, ids);
  } catch {
    return null;
  }
}
