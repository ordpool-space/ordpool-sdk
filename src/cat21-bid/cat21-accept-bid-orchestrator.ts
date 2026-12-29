import { sendUnlessOut } from '../cat21-broadcast/send-unless-out.js';
import type { TxChainStatus } from '../inscribe/inscribe-history.js';
import { acceptBid as acceptBidCore, AcceptBidCoreParams, acceptConsentContext, assertSellerCoinValue, BidValueDiffersError, readBidCatUtxo } from '../cat21-core/accept-bid.core.js';
import { OpenSignature, type OpenSignatureFields } from '../cat21-core/open-signature.js';
import { consentGiven, withConsentStale, type AssetConsent, type AssetConsentRequest, type ConsentStale } from '../cat21-core/asset-consent.js';
import { GivenConsents } from '../cat21-core/given-consents.js';
import { landingInfoFields, type LandingInfoFields } from '../cat21-core/asset-names.js';
import { askedBy, NOTHING_ASKED } from '../cat21-core/cat-coin-asked.js';
import { catUtxoConsentRequest, catUtxoStayInfo } from '../cat21-core/cat-utxo-consent.js';
import {
  CatUtxoRefusedError,
  acceptCheck,
  assertCatCoinUnspent,
  catUtxoAwareFailure,
  preSignFailure,
  isCatUtxoRefusal,
  namedCoinContentOf,
  type BidNamesOrPreview,
  type CatUtxoContent,
  type CatUtxoContentPort,
  type CatUtxoRefusal,
  type NamedCoinContent,
} from '../cat21-core/cat-utxo-content.js';
import type { CatId } from '../cat21-core/cat-id.js';
import type { InscriptionId } from '../cat21-core/inscription-id.js';
import { BroadcastOutcome } from '../cat21-core/ports.js';
import { CatOutpoint } from '../cat21-share/cat-outpoint.js';
import { Network } from '../network.js';
import { PaymentAddress } from '../wallet/address-types.js';
import { walletIdentity } from '../wallet/wallet-identity.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { Cat21BidPreview, previewCat21Bid, validateCat21BidPsbt } from './cat21-bid.helper.js';
import { Cat21BidValidation } from './cat21-bid.types.js';
import { decodePastedPsbt } from './decode-pasted-psbt.js';
import { errorMessage } from '../wallet/wallet-error.js';
import { handOut } from '../cat21-broadcast/hand-out.js';
import { OneSend } from '../history/one-send.js';
import type { OpenSends } from '../history/open-sends.js';
import { TxFailurePatch, TxFailureSnapshotFields, NO_TX_FAILURE, bidUnreadableFailure, bidValueDiffersFailure, failureOutlivesWallet, previewFailure } from '../cat21-broadcast/tx-failure-message.js';
import { sameInput } from '../cat21-core/orchestrator-support.js';
import { ReadAgain } from '../cat21-core/read-again.js';
import { isWithoutAnswer } from '../cat21-core/unanswered-read.js';
import { awaitsClick, readsAgainAsIs, retryAsIs, type RetrySnapshotFields } from '../cat21-core/awaits-click.js';

/**
 * FRAMEWORK-AGNOSTIC seller-side accept-bid API. Plain class.
 * The seller pastes a buyer-built bid PSBT; the orchestrator decodes it,
 * validates against the seller's intent (right cat / price floor / payout
 * address / sniping-proof shape) via the shared `validateCat21BidPsbt`,
 * then on `acceptBid()` signs the seller's cat input 0 and broadcasts by
 * delegating to `accept-bid.core`'s `acceptBid` (no duplication). There is
 * NO coin selection here — the buyer already funded the bid. State ships
 * through a plain `subscribe(listener)` callback.
 */

export type AcceptBidOrchestratorState =
  | 'idle' | 'parsed' | 'invalid' | 'accepting' | 'success' | 'error';

export interface AcceptBidWalletContext {
  type: KnownOrdinalWalletType;
  /** Seller's ordinals identity — the cat at input 0 belongs to it. */
  ordinalsAddress: string;
  /** Seller's ordinals pubkey hex (input 0's taproot internal key). */
  ordinalsPublicKey: string;
  /** The wallet's payment address. With it a switch of only that address is seen as another wallet. */
  paymentAddress: string;
}

export interface AcceptBidOrchestratorDeps {
  /**
   * What the page sent and still looks after: one object per loaded page,
   * given to every flow on it and shown in one place that every view has.
   */
  openSends: OpenSends;
  broadcast(signedTxHex: string): Promise<BroadcastOutcome>;
  /** Where a transaction is (`esploraTxStatus`). Asked when a coin is already spent: a wallet outside the browser may have sent the transaction itself. */
  txStatus(txid: string): Promise<TxChainStatus>;
  /**
   * Reads the cat UTXO before the seller signs. ord's accept rule applies to
   * it (`bidAcceptRefusal`): unknown content, runes, nothing on it, or
   * anything not named in `setExpectedNames` is refused
   * (`CatUtxoRefusedError`). `UtxoContentScanner` implements it.
   */
  catUtxoContent: CatUtxoContentPort;
  network: Network;
}

/** The seller's decoded + validated view of a pasted bid, shown pre-sign. */
export interface AcceptBidPreview {
  psbtBytes: Uint8Array;
  /** Cat being sold — sat 0 of this UTXO is the cat sat. */
  catUtxo: CatOutpoint;
  /**
   * What the seller earns. Counted from the coin's value as the bid states
   * it until `catUtxoContent` is read; a bid whose value is not the coin's
   * turns `invalid` then.
   */
  pricePaidSats: number;
  /** The value of output 0, where the cat lands for the buyer (`Cat21BidValidationResult.postageSats`). */
  postageSats: number;
  /** The seller input's value, which output 1 pays back to the seller with the price. */
  sellerInputValueSats: number;
}

export interface AcceptBidSnapshot extends TxFailureSnapshotFields, RetrySnapshotFields, OpenSignatureFields, LandingInfoFields {
  state: AcceptBidOrchestratorState;
  pastedBid: string | null;
  floorPriceSats: number | null;
  expectedCatUtxo: CatOutpoint | null;
  /**
   * Every cat the seller hands over, bonus cats included, by cat id
   * (`setExpectedNames`). Null until set; `acceptBid()` refuses to start
   * without it.
   */
  expectedCatIds: readonly CatId[] | null;
  /** Every ord inscription the seller hands over, by inscription id (`setExpectedNames`); null until set. */
  expectedInscriptionIds: readonly InscriptionId[] | null;
  expectedSellerPaymentAddress: PaymentAddress | null;
  preview: AcceptBidPreview | null;
  /**
   * What the pasted bid says, read without a wallet (`previewCat21Bid`):
   * the price to show before the seller connects. Set only while `state` is
   * `idle` because the cat, payment address or floor is still missing; once
   * those are set the validator decides and `preview` carries the price.
   * UNVERIFIED: a page labels it as the bid's claim, never as a checked one.
   */
  unverifiedPreview: Cat21BidPreview | null;
  validationResult: Cat21BidValidation | null;
  /**
   * Everything on the seller's UTXO, wherever on it each sits
   * (`readBidCatUtxo`): the list the seller names. Read once the bid is
   * `parsed`; null until the read lands. A UTXO ord's accept refuses before
   * looking at names (unknown content, runes, nothing on it) ends in
   * `state: 'error'` with `failureCode: 'cat-utxo-refused'`.
   */
  catUtxoContent: CatUtxoContent | null;
  /**
   * ord's accept rule applied to `catUtxoContent` and the names
   * (`bidAcceptRefusal`), so a page shows a
   * missing, unexpected or repeated name before the click and an agent reads
   * the same reason and ids. Null while either input is missing and when the
   * names match. `acceptBid()` applies the same rule again on a fresh read.
   */
  acceptRefusal: CatUtxoRefusal | null;
  /**
   * What the seller would hand over beyond the names (runes, items not
   * named, content that could not be checked), to be confirmed before the
   * click: one checkbox, unticked at first, labelled with `statements` word
   * for word. While it is not confirmed, `acceptRefusal` carries the
   * refusal it lifts. Null when nothing beyond the names leaves.
   */
  assetConsentRequest: AssetConsentRequest | null;
  /** True when `assetConsentRequest` is null or confirmed by `setAssetConsents`. The CTA needs it true. */
  assetConsentGiven: boolean;
  /**
   * Set when a confirmation was given for a request that has since changed
   * (`consentStaleOf`): its code and the sentence to show above the
   * checkbox. Null otherwise.
   */
  consentStale: ConsentStale | null;
  successTxId: string | null;
  channel: BroadcastOutcome['channel'] | null;
}

/** No question about the seller's coin, and nothing refused. */
const NOTHING_REFUSED = { acceptRefusal: null, ...NOTHING_ASKED };

/**
 * Maximum acceptable paste size in bytes. PSBTs above this are rejected before
 * decoding to prevent OOM / tab-crash via a malicious `?bid=…` link. A real
 * CAT-21 bid is <1 KB on chain; 256 KiB is generous headroom.
 */
const MAX_PASTED_BID_BYTES = 256 * 1024;

export class Cat21AcceptBidOrchestrator {
  static readonly MAX_PASTED_BID_BYTES = MAX_PASTED_BID_BYTES;

  private wallet: AcceptBidWalletContext | null = null;
  private readonly send: OneSend;
  private readonly signature = new OpenSignature(() => this.wallet);
  /** Full identity, not one address: see `walletIdentity`. */
  private lastWalletIdentity: string | null = null;
  private humanUiOptOut = false;
  /** Increments per cat UTXO read; a read whose number is no longer current is dropped. */
  private readSeq = 0;
  private snap: AcceptBidSnapshot = {
    state: 'idle',
    requestLeftOpen: null,
    isSigned: false,
    pastedBid: null,
    floorPriceSats: null,
    expectedCatUtxo: null,
    expectedCatIds: null,
    expectedInscriptionIds: null,
    expectedSellerPaymentAddress: null,
    preview: null,
    unverifiedPreview: null,
    validationResult: null,
    catUtxoContent: null,
    ...NOTHING_REFUSED, consentStale: null,
    errorMessage: null,
    userMessage: null,
    userMessageCounts: [],
    failureCode: null,
    canRetryAsIs: false,
    successTxId: null,
    channel: null,
  };
  private readonly listeners = new Set<(s: AcceptBidSnapshot) => void>();
  private readonly again = new ReadAgain(() => {
    if (this.snap.preview) void this.readCatUtxo(this.snap.preview.catUtxo, 'error');
  });

  constructor(private readonly deps: AcceptBidOrchestratorDeps) {
    this.send = new OneSend(deps.openSends, { action: 'accept', network: deps.network });
  }

  getSnapshot(): AcceptBidSnapshot {
    return this.snap;
  }

  subscribe(listener: (s: AcceptBidSnapshot) => void): () => void {
    this.listeners.add(listener);
    this.again.setAudience(true);
    listener(this.snap);
    return () => {
      this.listeners.delete(listener);
      this.again.setAudience(this.listeners.size > 0);
    };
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
  setWallet(wallet: AcceptBidWalletContext | null): void {
    this.wallet = wallet;
    this.patch({}); // `requestLeftOpen` follows the wallet, also when the form is kept
    const identity = wallet ? walletIdentity(wallet) : null;
    if (!wallet) {
      if (this.lastWalletIdentity !== null) {
        const { state, errorMessage, userMessage, userMessageCounts, failureCode } = this.snap;
        const kept = failureOutlivesWallet(this.snap) ? { state, errorMessage, userMessage, userMessageCounts, failureCode } as TxFailurePatch : {};
        this.resetFormFields();
        this.patch(kept);
      }
      this.lastWalletIdentity = null;
      return;
    }
    if (this.lastWalletIdentity === null || this.lastWalletIdentity === identity) {
      // An error without a pasted bid is what the last wallet's try ended with; one about a bid pasted before connecting stays.
      if (this.lastWalletIdentity === null) {
        const outlived = this.mayBeOut;
        this.mayBeOut = false;
        if (this.snap.state === 'error' && this.snap.pastedBid === null) this.patch({ state: 'idle', ...NO_TX_FAILURE });
        else if (outlived) this.revalidate();
      }
      this.lastWalletIdentity = identity;
      return;
    }
    this.lastWalletIdentity = identity;
    this.resetFormFields();
  }

  /**
   * Decode + validate the pasted bid. Pure transition — no wallet calls.
   * Safe to call repeatedly as the user edits. Stays `idle` until the expected
   * cat, seller payout address, AND floor are all set (without them any bid
   * could redirect payment / pass a 1-sat price).
   */
  setPastedBid(paste: string | null): void {
    const trimmed = paste && paste.trim() ? paste.trim() : null;
    if (trimmed === this.snap.pastedBid) return;
    if (!trimmed) {
      this.patch({ pastedBid: null, preview: null, unverifiedPreview: null, validationResult: null, ...NOTHING_REFUSED, state: 'idle' });
      return;
    }
    if (trimmed.length > MAX_PASTED_BID_BYTES) {
      const msg = `Pasted bid too large: ${trimmed.length} bytes > ${MAX_PASTED_BID_BYTES} cap`;
      this.patch({
        pastedBid: trimmed, ...bidUnreadableFailure(msg), preview: null, unverifiedPreview: null, ...NOTHING_REFUSED, state: 'invalid',
        validationResult: { ok: false, reason: 'malformed-bid-psbt', detail: msg },
      });
      return;
    }
    this.consents.inputChanged();
    this.patch({ pastedBid: trimmed });
    this.revalidate();
  }

  setFloorPriceSats(sats: number): void {
    if (!Number.isFinite(sats) || sats < 0 || Math.floor(sats) === this.snap.floorPriceSats) return;
    this.consents.inputChanged();
    this.patch({ floorPriceSats: Math.floor(sats) });
    this.revalidate();
  }

  /**
   * Human-UI opt-out for the floor safety-net: floor stays 0 across resets (the
   * seller reads `pricePaidSats` in the summary before signing — the human is
   * the check). Bot / headless consumers must NOT call this; they set an
   * explicit floor per-run so a forgotten value can't pass a 1-sat bid.
   */
  disableFloorGate(): void {
    this.humanUiOptOut = true;
    this.patch({ floorPriceSats: 0 });
    this.revalidate();
  }

  setExpectedCatUtxo(utxo: CatOutpoint | null): void {
    if (sameInput(utxo, this.snap.expectedCatUtxo)) return;
    this.consents.inputChanged();
    this.patch({ expectedCatUtxo: utxo });
    this.revalidate();
  }

  /**
   * Name everything the seller hands over (ord's repeatable `--inscription`,
   * as two lists): every cat on the seller's UTXO, bonus cats included, by cat
   * id, and every ord inscription on it, by inscription id. Usually the
   * `catUtxoContent.assets` the seller confirmed. A lockTime-21 reveal is a
   * cat and an inscription and goes in both lists; a name passed twice is
   * refused as ord refuses it. Null clears both.
   *
   * The names are part of what `assetConsentRequest` asks: other names can
   * make another request, and a confirmation given for the earlier one does
   * not count for it. Set the names before the seller ticks the checkbox, and
   * leave them alone while a request is confirmed.
   */
  setExpectedNames(names: NamedCoinContent | null): void {
    const next: BidNamesOrPreview = {
      expectedCatIds: names ? [...names.catIds] : null,
      expectedInscriptionIds: names ? [...names.inscriptionIds] : null,
    };
    const { expectedCatIds, expectedInscriptionIds } = this.snap;
    if (sameInput(next, { expectedCatIds, expectedInscriptionIds })) return;
    this.patch({ ...next, ...this.acceptStateOf(this.snap.catUtxoContent, namedCoinContentOf(next)) });
  }

  /**
   * The seller's confirmations of `assetConsentRequest`: each one a ticked
   * checkbox. Empty withdraws them. A confirmation binds to the request it
   * was given for; a different bid or different contents need a new one.
   */
  setAssetConsents(consents: ReadonlyArray<AssetConsent>): void {
    this.consents.set(consents);
    const { catUtxoContent, assetConsentRequest } = this.snap;
    // While the coin is read again its request stands (`revalidate`); the read decides `acceptRefusal`.
    this.patch(catUtxoContent === null && assetConsentRequest
      ? { assetConsentRequest, assetConsentGiven: consentGiven(assetConsentRequest, consents) }
      : this.acceptStateOf(catUtxoContent, namedCoinContentOf(this.snap)));
    if (this.isRefusedCoin) this.revalidate();
  }
  private readonly consents = new GivenConsents();
  /** The last click was refused for what the coin carries, before the wallet was asked: the next checkbox reads the coin again and opens the form. */
  private isRefusedCoin = false;

  /**
   * ord's accept rule on the content and the names, with what a confirmation
   * lifts: a refusal no confirmation lifts stays `acceptRefusal`; what leaves
   * beyond the names becomes `assetConsentRequest`, and its refusal stays
   * until it is confirmed.
   */
  private acceptStateOf(content: CatUtxoContent | null, names: NamedCoinContent | null): Pick<AcceptBidSnapshot, 'acceptRefusal' | 'assetConsentRequest' | 'assetConsentGiven' | keyof LandingInfoFields> {
    const none = NOTHING_REFUSED;
    const preview = this.snap.preview;
    const cat = this.snap.expectedCatUtxo;
    const paidTo = this.snap.expectedSellerPaymentAddress;
    if (!content || !names || !preview || !cat || !paidTo || !this.wallet) return none;
    let checked: ReturnType<typeof acceptCheck>;
    try {
      checked = acceptCheck(content, names);
    } catch {
      // A name that is not a cat id or an inscription id: `acceptBid()` throws on it.
      return none;
    }
    if (isCatUtxoRefusal(checked)) return { ...none, acceptRefusal: checked };
    if (!checked.leaving) return none;
    const context = acceptConsentContext({
      network: this.deps.network, ordinalsAddress: this.wallet.ordinalsAddress, bidPsbt: preview.psbtBytes, expectedSellerUtxo: cat, expectedSellerPaymentAddress: paidTo,
    });
    const request = catUtxoConsentRequest(checked.leaving, checked.content, context);
    if (request === 'underivable') return { ...none, acceptRefusal: checked.leaving.refusal };
    const stays = landingInfoFields(catUtxoStayInfo(checked.content, context));
    if (request === null) return { ...none, ...stays };
    const given = consentGiven(request, this.consents.given);
    return { acceptRefusal: given ? null : checked.leaving.refusal, assetConsentRequest: request, assetConsentGiven: given, ...stays };
  }

  /**
   * Set the address the seller expects the payment output (output 1) at.
   * Branded `PaymentAddress` (SDK HARD RULE "Never derive a payment address
   * from an on-chain lookup"): pass a value from the connected wallet or the
   * URL permalink, never from an ord / electrs ownership query.
   */
  setExpectedSellerPaymentAddress(address: PaymentAddress | null): void {
    if (address === this.snap.expectedSellerPaymentAddress) return;
    this.consents.inputChanged();
    this.patch({ expectedSellerPaymentAddress: address });
    this.revalidate();
  }

  /**
   * Sign the seller's cat input 0 and broadcast. Delegates to
   * `accept-bid.core`'s `acceptBid` (validate → sign → broadcast), which
   * re-validates and refuses to sign a mismatched bid. Requires a validated
   * paste (`state === 'parsed'`) and a connected wallet. After a declined
   * signature it may be called again (`awaitsClick`), with the same checks.
   */
  async acceptBid(
    promptForSignedPsbt?: (unsigned: { base64: string; hex: string }) => Promise<string>,
  ): Promise<BroadcastOutcome> {
    const wallet = this.wallet;
    const preview = this.snap.preview;
    const expectedCat = this.snap.expectedCatUtxo;
    const names = namedCoinContentOf(this.snap);
    const expectedAddr = this.snap.expectedSellerPaymentAddress;
    const floor = this.snap.floorPriceSats;
    if (!wallet) throw new Error('No wallet connected');
    if (!preview || !awaitsClick(this.snap)) throw new Error('No validated bid to accept');
    if (!expectedCat || !names || !expectedAddr || floor === null) throw new Error('Bid form incomplete');

    const { prompt: ask, failure, exported } = handOut(promptForSignedPsbt);
    let isWalletAsked = false;
    this.send.begin();
    this.patch({ state: 'accepting', ...NO_TX_FAILURE, successTxId: null, channel: null });
    try {
      const outcome = await this.signature.run(wallet, async (beforeSending) => {
        const params: AcceptBidCoreParams = {
          walletType: wallet.type,
          network: this.deps.network,
          ordinalsAddress: wallet.ordinalsAddress,
          ordinalsPublicKey: wallet.ordinalsPublicKey,
          bidPsbt: preview.psbtBytes,
          expectedSellerUtxo: { txid: expectedCat.txid, vout: expectedCat.vout },
          expectedCatIds: names.catIds,
          expectedInscriptionIds: names.inscriptionIds,
          floorPriceSats: floor,
          expectedSellerPaymentAddress: expectedAddr,
          assetConsents: this.consents.given,
        };
        return acceptBidCore(params, {
          broadcast: {
            broadcast: async (txHex) => {
              beforeSending();
              this.patch({}); // `isSigned`
              this.send.sending(txHex);
              const send = async (h: string) => (await this.deps.broadcast(h)).txid;
              return { txid: await sendUnlessOut(txHex, 'accept', { send, txStatus: (id) => this.deps.txStatus(id) }), channel: 'mempool' };
            },
          },
          catUtxoContent: this.deps.catUtxoContent,
          promptForSignedPsbt: ask,
          onWalletAsked: () => { isWalletAsked = true; },
        });
      });
      const isGone = this.wallet === null || walletIdentity(this.wallet) !== walletIdentity(wallet);
      this.send.succeeded(outcome.txid, wallet.paymentAddress, { isShown: isGone });
      this.patch({ state: 'success', successTxId: outcome.txid, channel: outcome.channel });
      return outcome;
    } catch (err) {
      // Refused for what the coin carries now: the page shows that list, unconfirmed, and confirming it goes on.
      const refused = !isWalletAsked && err instanceof CatUtxoRefusedError && err.consentRequest ? err : null;
      // Every change of the bid, the cat, the terms or the wallet makes a new preview or none.
      if (refused && (this.snap.preview !== preview || !sameInput(namedCoinContentOf(this.snap), names))) {
        this.patch({ state: 'idle', ...NO_TX_FAILURE });
        this.revalidate();
        throw err;
      }
      const failed = preSignFailure(err, failure, errorMessage(err));
      this.send.failed(err, failed, wallet.paymentAddress, exported());
      const nothingSent = exported() === null && !failureOutlivesWallet(failed);
      // With a new list to confirm, the checkbox is the way on, not the next click.
      const readsAgain = refused === null && readsAgainAsIs({ failureCode: failed.failureCode, isWalletAsked });
      this.patch({
        state: 'error', ...failed, canRetryAsIs: readsAgain || retryAsIs({ failureCode: failed.failureCode, nothingSent }),
        ...(refused ? { catUtxoContent: null, ...askedBy(refused) } : {}),
      });
      this.isRefusedCoin = refused !== null;
      if (refused) this.consents.refused();
      this.mayBeOut = failureOutlivesWallet(this.snap) && !awaitsClick(this.snap);
      throw err;
    }
  }

  /**
   * Gives up a signature request whose wallet is no longer connected, for the
   * button next to `requestLeftOpen`. A signature that arrives later is thrown
   * away. `false` when there is nothing to give up, also once sending began.
   */
  abandonSignature(): boolean {
    return this.signature.abandon();
  }

  /** Wipe paste + parse result + any prior outcome. Keeps the wallet connected. */
  reset(): void {
    this.resetFormFields();
  }

  // --- internals ----------------------------------------------------------

  /**
   * The last acceptance may be on its way. Until `reset()` or another wallet
   * the form is read as before, but its failure and `error` stay: another
   * floor or bid does not answer whether the cat is already sold. Never after
   * a declined signature: the next click is open then, and it needs the form
   * read in full, with what the coin carries.
   */
  private mayBeOut = false;

  private revalidate(): void {
    this.isRefusedCoin = false;
    this.again.stop();
    const paste = this.snap.pastedBid;
    if (!paste) {
      // An error without a pasted bid outlived its wallet (`setWallet`); a change to the form does not answer it.
      const state = this.snap.state === 'error' ? 'error' : 'idle';
      this.patch({ preview: null, unverifiedPreview: null, validationResult: null, ...NOTHING_REFUSED, state });
      return;
    }
    let psbtBytes: Uint8Array;
    try {
      psbtBytes = decodePastedPsbt(paste);
    } catch (err) {
      const msg = errorMessage(err);
      this.patch({
        ...bidUnreadableFailure(msg), preview: null, unverifiedPreview: null, ...NOTHING_REFUSED, state: 'invalid',
        validationResult: { ok: false, reason: 'malformed-bid-psbt', detail: msg },
      });
      return;
    }

    const expectedCat = this.snap.expectedCatUtxo;
    const expectedAddr = this.snap.expectedSellerPaymentAddress;
    const floor = this.snap.floorPriceSats;
    if (!expectedCat || !expectedAddr || floor === null) {
      // Form incomplete: never run the validator (see setPastedBid doc). Stay
      // idle, with what the bid claims for a page shown before connecting.
      const claim = previewCat21Bid({ psbt: psbtBytes });
      this.patch({ state: 'idle', preview: null, unverifiedPreview: claim.ok ? claim : null, ...NOTHING_REFUSED });
      return;
    }

    let validation: Cat21BidValidation;
    try {
      validation = validateCat21BidPsbt({
        psbt: psbtBytes,
        expectedSellerUtxo: expectedCat,
        floorPriceSats: floor,
        expectedSellerPaymentAddress: expectedAddr,
        network: this.deps.network,
      });
    } catch (err) {
      validation = { ok: false, reason: 'malformed-bid-psbt', detail: errorMessage(err) };
    }

    if (validation.ok) {
      // The same coin is only read again: its request stays on screen, with its
      // confirmation, until the read says what is asked.
      const sameCoin = sameInput(this.snap.preview?.catUtxo ?? null, expectedCat);
      this.patch({
        validationResult: validation,
        ...NO_TX_FAILURE,
        unverifiedPreview: null,
        preview: { psbtBytes, catUtxo: expectedCat, pricePaidSats: validation.pricePaidSats, postageSats: validation.postageSats, sellerInputValueSats: validation.sellerInputValueSats },
        catUtxoContent: null,
        ...(sameCoin && this.snap.assetConsentRequest ? {} : NOTHING_REFUSED),
        state: 'parsed',
      });
      void this.readCatUtxo(expectedCat, 'parsed');
    } else {
      this.patch({ validationResult: validation, ...NO_TX_FAILURE, preview: null, unverifiedPreview: null, catUtxoContent: null, ...NOTHING_REFUSED, state: 'invalid' });
    }
  }

  /**
   * Reads the seller's cat UTXO for the parsed bid; a newer revalidation
   * supersedes it. A read without a usable answer is repeated (`ReadAgain`),
   * and its sentence stays until the coin is read. `from` is the state the
   * read starts in; what it finds counts only while the form is still there.
   */
  private async readCatUtxo(cat: CatOutpoint, from: 'parsed' | 'error'): Promise<void> {
    const seq = ++this.readSeq;
    const { preview } = this.snap;
    const isCurrent = () => seq === this.readSeq && this.snap.state === from && this.snap.preview === preview;
    const outpoint = `${cat.txid}:${cat.vout}`;
    try {
      // The indexes may still call a coin free that this page has spent.
      assertCatCoinUnspent(outpoint, 'accept');
      // Lists the coin for the seller to name; the names are checked in
      // `acceptRefusal` and again by `acceptBid()`.
      const content = await readBidCatUtxo(
        { expectedSellerUtxo: cat, expectedCatIds: null, expectedInscriptionIds: null },
        this.deps.catUtxoContent,
        'accept',
      );
      if (!isCurrent() || !preview) return;
      assertCatCoinUnspent(outpoint, 'accept');
      assertSellerCoinValue({ bidPsbt: preview.psbtBytes, expectedSellerUtxo: cat }, content);
      this.again.stop();
      this.patch({ state: 'parsed', ...NO_TX_FAILURE, catUtxoContent: content, ...this.acceptStateOf(content, namedCoinContentOf(this.snap)) });
    } catch (err) {
      if (!isCurrent()) return;
      if (err instanceof BidValueDiffersError) {
        this.patch({
          catUtxoContent: null, preview: null, ...NOTHING_REFUSED, state: 'invalid', ...bidValueDiffersFailure(err.detail),
          validationResult: { ok: false, reason: 'wrong-seller-input-value', detail: err.detail },
        });
        return;
      }
      this.patch({ catUtxoContent: null, ...NOTHING_REFUSED, state: 'error', canRetryAsIs: false, ...catUtxoAwareFailure(err, previewFailure, errorMessage(err)) });
      if (err instanceof CatUtxoRefusedError && isWithoutAnswer(err.unknownCause)) this.again.failed();
      else this.again.stop();
    }
  }

  private resetFormFields(): void {
    this.mayBeOut = false;
    this.isRefusedCoin = false;
    this.patch({
      pastedBid: null,
      preview: null, unverifiedPreview: null,
      validationResult: null,
      catUtxoContent: null,
      ...NOTHING_REFUSED,
      // Reset floor to null so the "explicit floor required" gate fires again
      // on the next paste. Human-UI opt-out keeps 0 across resets.
      floorPriceSats: this.humanUiOptOut ? 0 : null,
      expectedCatUtxo: null,
      expectedCatIds: null,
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
   * pasted bid that cannot be read is `bid-unreadable`, a refused
   * signature or broadcast is read by `sendFailure`.
   */
  private patch(next: Omit<Partial<AcceptBidSnapshot>, keyof TxFailureSnapshotFields> & TxFailurePatch): void {
    if (next.successTxId === null) this.send.leave();
    if (next.assetConsentRequest !== undefined) this.consents.asked(next.assetConsentRequest ? [next.assetConsentRequest] : []);
    next = withConsentStale(next, this.consents.given);
    if (this.mayBeOut) {
      const { errorMessage: _raw, userMessage: _told, userMessageCounts: _counts, failureCode: _code, ...rest } = next;
      next = { ...rest, state: 'error' };
    }
    this.snap = { ...this.snap, ...this.signature.hold(next) };
    for (const l of this.listeners) l(this.snap);
  }
}
