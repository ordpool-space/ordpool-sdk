import { sendUnlessOut } from '../cat21-broadcast/send-unless-out.js';
import type { TxChainStatus } from '../inscribe/inscribe-history.js';
import { insufficientFunds, payerOf, withInsufficientFunds, type InsufficientFunds } from '../cat21-fee/insufficient-funds.js';
import { OpenSignature, type OpenSignatureFields } from '../cat21-core/open-signature.js';
import { firstValueFrom, from } from 'rxjs';
import { assertCatCoinUnspent, catUtxoAwareFailure, CatUtxoRefusedError, readCatUtxoForTransfer, type CatUtxoContent, type CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import { ErrorExit } from '../cat21-core/error-exit.js';
import { GivenConsents } from '../cat21-core/given-consents.js';
import { consentGiven, withConsentStale, type AssetConsent, type AssetConsentRequest, type ConsentStale } from '../cat21-core/asset-consent.js';
import { hex } from '@scure/base';

import {
  buildTransfer,
  consentedTransfer,
  simulateTransfer,
  TransferCoreParams,
  TransferSimulationResult,
  TransferStatus,
} from '../cat21-core/transfer.core.js';
import { DroppedSelection, FundingPinContent } from '../cat21-core/select-funding.js';
import { ContentScanPort, CoreFundingUtxo } from '../cat21-core/ports.js';
import { IndexPorts, PreviewReads } from '../cat21-core/preview-reads.js';
import { assertPickUnspent, assertPinnedContentFresh, executeFailure, makeUtxosPort, sameSelection, scanWhile, SnapshotStore, toCoreFundingPin, toCoreFundingUtxo, withShownContent } from '../cat21-core/orchestrator-support.js';
import {
  AnnotatedFundingUtxo,
  emptyRecommendation,
  FundingRecommendation,
  insufficientRecommendation,
  liftRecommendationByOutpoint,
  FundingTopologySetting,
  resolveFundingTopology,
} from '../cat21-fee/funding-safety.js';
import { assertPinnedFundingResolved } from '../cat21-fee/funding-selection-changed-error.js';
import { sameWallet } from '../wallet/wallet-identity.js';
import { CandidateFeeRow } from '../cat21-fee/candidate-fees.js';
import { Network } from '../network.js';
import { findSignerOrThrow } from '../wallet/signers/index.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import { Cat21Holding } from './cat21-transfer.types.js';
import { OwnSpendWatch, PaymentCoins } from '../cat21-core/own-spends.js';
import { adoptKeptSpends } from '../history/kept-spends.js';
import type { WalletHistoryStores } from '../history/wallet-history-store.js';
import { errorMessage } from '../wallet/wallet-error.js';
import { isRelayableFeeRate } from '../cat21-fee/min-relay-fee.js';
import { handOut } from '../cat21-broadcast/hand-out.js';
import { OneSend } from '../history/one-send.js';
import type { OpenSends } from '../history/open-sends.js';
import { TxFailurePatch, TxFailureSnapshotFields, NO_TX_FAILURE, coinsUnavailableFailure, failureOutlivesWallet, previewFailure } from '../cat21-broadcast/tx-failure-message.js';
import { PreviewSnapshotFields, refuseStalePreview, sameInput } from '../cat21-core/orchestrator-support.js';
import { unfundedError } from '../cat21-core/coin-details.js';
import { awaitsClick, retryAsIs, type RetrySnapshotFields } from '../cat21-core/awaits-click.js';

/**
 * FRAMEWORK-AGNOSTIC high-level transfer API. Plain class. Owns
 * the transfer state machine; delegates the preview (content-checked funding
 * pick + two-pass fee + dust-absorb) to `transfer.core`'s `simulateTransfer`
 * and the build to `buildTransfer` (no duplication), and wires wallet-backed
 * sign+broadcast INTERNALLY via `findSignerOrThrow` (`signer.signTransfer`).
 * State ships through a plain `subscribe(listener)` callback; a consumer
 * imports it ready-made and binds in one line.
 *
 * The cat UTXO is preserved (output 0 = the whole cat value); funding covers
 * ONLY the miner fee (golden rule).
 */

export type TransferOrchestratorState =
  | 'idle' | 'loading-utxos' | 'ready' | 'transferring' | 'success' | 'error';

export interface TransferWalletContext {
  type: KnownOrdinalWalletType;
  ordinalsAddress: string;
  /** hex-encoded ordinals public key (signs the cat input). */
  ordinalsPublicKey: string;
  paymentAddress: string;
  /** hex-encoded payment public key (signs the funding inputs). */
  paymentPublicKey: string;
}

export interface TransferOrchestratorDeps {
  /**
   * What the page sent and still looks after: one object per loaded page,
   * given to every flow on it and shown in one place that every view has.
   */
  openSends: OpenSends;
  getUtxos(paymentAddress: string): Promise<TxnOutput[]>;
  scan: ContentScanPort;
  /**
   * Reads the cat UTXO before a plan is built; a UTXO carrying cats on other
   * sats, ord inscriptions or runes is refused (`CatUtxoRefusedError`).
   * `UtxoContentScanner` implements it.
   */
  catUtxoContent: CatUtxoContentPort;
  /**
   * How this consumer's wallet lays out its addresses, deciding whether a
   * dirty-only funding pool produces a NOTICE (separate payment address) or a
   * blocking WARNING (one address for everything).
   *
   * Pass `'derive'` and it is worked out from the connected wallet. UI and
   * agent callers both do; they get the same answer, because the decision is
   * the same decision. Omitting it keeps the blocking answer, which protects a
   * caller who forgot rather than expressing anything about agents.
   */
  fundingTopology?: FundingTopologySetting;
  broadcast(signedTxHex: string): Promise<string>;
  /** Where a transaction is (`esploraTxStatus`). Asked when a coin is already spent: a wallet outside the browser may have sent the transaction itself. */
  txStatus(txid: string): Promise<TxChainStatus>;
  /**
   * Where the page keeps what was minted and inscribed: a coin spent there
   * before the page was loaded is not offered again. Null when it keeps nothing.
   */
  history: WalletHistoryStores | null;
  network: Network;
}

export interface TransferSimulationView {
  /** The transfer's vsize, measured from the build the fee is priced on. */
  vsize: number;
  feeSats: number;
  /** What the fee pays over the rate, the same figure as `fundingUtxo`'s row in `candidateFees`. */
  absorbedSubDustSats: number;
  changeSats: number;
  fundingUtxo: CoreFundingUtxo;
  /** Output-0 size the build will emit (= the incoming cat value under PRESERVE, or the explicit targetPostageSats). */
  catOutputSats: number;
}

export interface TransferSnapshot extends TxFailureSnapshotFields, RetrySnapshotFields, PreviewSnapshotFields, OpenSignatureFields {
  state: TransferOrchestratorState;
  catUtxo: Cat21Holding | null;
  recipientAddress: string | null;
  feeRate: number | null;
  /**
   * The pinned coin, with what was shown on it when it was chosen (`bucket`,
   * `assets`, filled from the recommendation when the caller passed a bare
   * coin). A later scan finding more on it drops the pin as `contents-changed`.
   */
  selectedFundingUtxo: (TxnOutput & FundingPinContent) | null;
  /**
   * Optional cat-UTXO resize (GROW to rescue a sub-dust cat or
   * self-provision a cold wallet; SHRINK to trim a chunky one).
   * null = PRESERVE the incoming size (the golden-rule default).
   */
  targetPostageSats: number | null;
  // Candidates are lifted back to the consumer's TxnOutput domain (carrying
  // `status`, `transactionHex`, …) so a picker UI renders them directly.
  fundingRecommendation: FundingRecommendation<TxnOutput & AnnotatedFundingUtxo>;
  simulation: TransferSimulationView | null;
  /**
   * Everything that moves with the cat: every cat and ord inscription on the
   * cat's sat, from the last preview (`CatUtxoContent.assets`). Null until a
   * preview has read it, and after a failed preview. A page shows it before
   * the click; an agent reads the same field.
   */
  catUtxoContent: CatUtxoContent | null;
  /**
   * What the transfer would move beyond the cat's sat, to be confirmed
   * before the click: one checkbox per request, unticked at first, labelled
   * with `statements` word for word. Set from the last preview, or from its
   * refusal (`CatUtxoRefusedError.consentRequest`) while no matching
   * confirmation is given. Null when nothing beyond the cat's sat leaves.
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
  /**
   * What each candidate coin would cost as the funding input, on the same
   * outpoint key the recommendation uses (`outpointKey`). A picker binds to it
   * so every surface shows one figure, and `absorbedSubDustSats` tells a coin
   * that over-pays apart from one that cannot pay at all.
   */
  candidateFees: CandidateFeeRow[];
  /**
   * The two targets selection uses. A coin below `fundingRequirementSats`
   * cannot fund the action; selection PREFERS one clearing
   * `fundingPreferredSats`, the change-headroom target. Both are 0 before a
   * measurable plan exists, which says "unknown" rather than implying a floor.
   */
  fundingRequirementSats: number;
  fundingPreferredSats: number;
  /**
   * The coin the action WOULD spend, after the explicit pick is applied, and
   * the verdict that goes with it. `fundingRecommendation` answers "what would
   * we choose"; these answer "what happens if you press the button", which is
   * the question a CTA is gated on. `resolvedFundingStatus` is `scanning` while
   * a recompute is in flight and `null` after a failed one.
   */
  /**
   * Carries the coin's scan bucket and the assets the scan named on it
   * (`assets`): what an `asset-notice` must show, read off the coin that will
   * be spent, never off `fundingRecommendation.recommended`.
   */
  resolvedFundingUtxo: (CoreFundingUtxo & AnnotatedFundingUtxo) | null;
  resolvedFundingStatus: TransferStatus | null;
  /**
   * What to tell the person when nothing covers: the case, the amount to
   * send and where (`insufficientFunds`). Set exactly when `resolvedFundingStatus` is
   * `insufficient` and the wallet's address is known; an agent reads the same.
   */
  insufficientFunds: InsufficientFunds | null;
  /**
   * Set when the coin the user PICKED is not the coin that will be spent,
   * with the reason: `gone` (no longer among the candidates) or
   * `below-requirement` (still there, no longer covers at this rate).
   * Cleared the moment the selection changes, and by `setWallet` and `reset`.
   *
   * `selectedFundingUtxo` records what was asked for, so without this a
   * consumer renders the resolved coin, is correct about the spend, and
   * silently moves the user onto a different coin than the one they chose.
   */
  droppedSelection: DroppedSelection | null;
  successTxId: string | null;
}

const EMPTY_RECOMMENDATION = emptyRecommendation<TxnOutput & AnnotatedFundingUtxo>();
const INSUFFICIENT_RECOMMENDATION = insufficientRecommendation<TxnOutput & AnnotatedFundingUtxo>();

export class Cat21TransferOrchestrator {
  /* jscpd:ignore-start -- per-operation orchestrator state and operational body, deliberately
     mirrored across the mint / transfer / bid / inscribe orchestrators: the same shape of
     held state plus setters, setWallet / loadUtxos, recompute and the operation method, each
     driving its own per-operation snapshot and core flow (whose fee math and return shape
     differ). Per the typed-triple rule these are parallel public surfaces, not a shared base.
     The reactive plumbing they DID share (snapshot store, utxos port, toCore) is factored
     into orchestrator-support; what stays is marked, not extracted. */
  private wallet: TransferWalletContext | null = null;
  private readonly signature = new OpenSignature(() => this.wallet);
  private readonly coins: PaymentCoins<TxnOutput>;
  private readonly send: OneSend;
  private readonly watch: OwnSpendWatch;
  /** The coins that may pay. */
  private get utxos(): TxnOutput[] {
    return this.coins.list;
  }
  /** True once `utxos` holds a completed read. An unread set is also `[]`, and only a read one can be called empty. */
  private get utxosRead(): boolean {
    return this.coins.isRead;
  }
  // Monotonic guard: a setter/wallet-change bumps this; an in-flight async
  // recompute whose captured seq is stale drops its result instead of
  // overwriting a newer snapshot (the plain-class replacement for switchMap).
  private recomputeSeq = 0;
  /** The recompute whose result the snapshot shows; equal to `recomputeSeq` when the preview is current. */
  private settledSeq = 0;
  /** What the last failed preview ended with, for an action called all the same (`unfundedError`). */
  private previewError: unknown = null;
  /** An input changed in the current tick; the stale-preview refusal names that case. */
  private changedThisTick = false;
  private readonly store = new SnapshotStore<TransferSnapshot>({
    state: 'idle',
    requestLeftOpen: null,
    isSigned: false,
    catUtxo: null,
    recipientAddress: null,
    feeRate: null,
    selectedFundingUtxo: null,
    targetPostageSats: null,
    fundingRecommendation: EMPTY_RECOMMENDATION,
    simulation: null, catUtxoContent: null,
    assetConsentRequest: null, assetConsentGiven: true, consentStale: null,
    candidateFees: [],
    fundingRequirementSats: 0,
    fundingPreferredSats: 0,
    resolvedFundingUtxo: null,
    previewUpToDate: false,
    resolvedFundingStatus: 'scanning', insufficientFunds: null,
    droppedSelection: null,
    errorMessage: null,
    userMessage: null,
    userMessageCounts: [],
    failureCode: null,
    canRetryAsIs: false,
    successTxId: null,
  }, (hasAudience) => this.watch.setAudience(hasAudience));
  /** Current snapshot; writes go only through `patch`. */
  private get snap(): TransferSnapshot {
    return this.store.snapshot;
  }

  constructor(private readonly deps: TransferOrchestratorDeps) {
    this.send = new OneSend(deps.openSends, { action: 'transfer', network: deps.network });
    this.coins = new PaymentCoins({
      getUtxos: (address) => deps.getUtxos(address),
      txStatus: (txid) => deps.txStatus(txid),
      adoptKept: async () => { await Promise.all([adoptKeptSpends(deps.history, deps.network), deps.openSends.adopt(deps.history, deps.network)]); },
    });
    this.watch = new OwnSpendWatch({ network: deps.network, txStatus: (txid) => deps.txStatus(txid), doubted: () => this.coins.doubted, reload: () => this.reloadCoins() });
  }

  getSnapshot(): TransferSnapshot {
    return this.store.snapshot;
  }

  subscribe(listener: (s: TransferSnapshot) => void): () => void {
    return this.store.subscribe(listener);
  }

  /**
   * Scan the covering coins again and recompute the recommendation and the
   * resolved pick, resolving once the new snapshot is out. A consumer that
   * re-scans a coin itself ("retry scan") calls this so the funding answer,
   * and a pin's `contents-changed`, follow what the scan now knows. Execute
   * re-checks a pinned coin against a fresh scan in any case.
   *
   * Only coins that cover the action are scanned again. A consumer retrying a
   * coin that does not cover scans that coin itself first; it is not a funding
   * candidate until it covers.
   */
  async rescanFunding(): Promise<void> {
    await this.recompute();
  }

  /**
   * Re-read the UTXO set for the CURRENT wallet, without resetting the form.
   *
   * Refetch the funding UTXOs for the connected wallet and recompute.
   *
   * The set is otherwise read ONCE, when the wallet connects, so a page that
   * connected while its funding transaction was still unconfirmed, or before
   * electrs had indexed it, stays stuck: the CTA sits disabled and no fee-rate
   * change fixes it, because the fee rate is not what is missing.
   *
   * Deliberately NOT polled here. How often to re-read, and on what event, is
   * the consumer's call. Leaves the fee rate and any expert-mode selection
   * alone, since neither is invalidated by new coins arriving.
   */
  async refreshUtxos(): Promise<void> {
    if (!this.wallet) return;
    await this.loadUtxos(this.wallet);
  }

  async setWallet(wallet: TransferWalletContext | null): Promise<void> {
    // A RE-EMISSION OF THE SAME WALLET IS A NO-OP: WalletService's subject
    // pushes the same wallet again on every onAccountChange, and re-running the
    // load drops this back through `loading-utxos`, which tears any control
    // gated on that state out of the DOM for a frame. A click landing there is
    // lost. Identity is the FULL tuple: one address treats a real change as a
    // re-emission. To re-read for the connected wallet, call `refreshUtxos()`.
    if (sameWallet(this.wallet, wallet)) return;
    this.wallet = wallet;
    this.recomputeSeq++; // invalidate any in-flight recompute from the old wallet
    const keepsFailure = !wallet && failureOutlivesWallet(this.snap);
    if (!keepsFailure) this.exit.clear();
    const failure: TxFailurePatch = keepsFailure ? {} : NO_TX_FAILURE;
    this.patch({ previewUpToDate: false });
    {
      this.patch({
        catUtxo: null, recipientAddress: null, selectedFundingUtxo: null, droppedSelection: null,
        targetPostageSats: null, assetConsentRequest: null, assetConsentGiven: true, ...failure, successTxId: null,
      });
    }
    if (!wallet) {
      this.coins.clear();
      this.patch({
        simulation: null, catUtxoContent: null, assetConsentRequest: null, assetConsentGiven: true, fundingRecommendation: EMPTY_RECOMMENDATION, candidateFees: [], fundingRequirementSats: 0, fundingPreferredSats: 0,
        resolvedFundingUtxo: null, resolvedFundingStatus: 'scanning',
        ...(keepsFailure ? {} : { state: 'idle' as const }),
      });
      return;
    }
    await this.loadUtxos(wallet);
  }

  private async loadUtxos(wallet: TransferWalletContext): Promise<void> {
    // Invalidate any in-flight recompute BEFORE the first await, not only
    // via the one at the end: the catch below returns early, so on a failed
    // load a recompute started by an earlier input would still hold a valid
    // seq, land afterwards, and patch stale rows over an emptied utxo set.
    this.recomputeSeq++;
    this.patch({ state: 'loading-utxos' });
    try {
      // Checked and deduped by `load`, not only in the SDK's own electrs readers: `getUtxos` is a
      // CONSUMER-supplied port, and electrs can list the same outpoint twice around
      // the moment a tx confirms. A consumer wiring its own fetch would otherwise
      // double-count a funding row and show a doubled balance.
      if (!await this.coins.load(wallet.paymentAddress)) return;
      this.patch(this.exit.coinsRead());
    } catch (err) {
      this.coins.clear();
      this.patch(this.exit.coinsUnread(coinsUnavailableFailure(`Failed to load UTXOs: ${errorMessage(err)}`)));
      return;
    }
    await this.recompute();
  }

  /**
   * Read the coins again for a person who waits (`OwnSpendWatch`), without
   * taking the form away. When the read fails the waiting goes on, and the
   * next question brings the next read.
   */
  private async reloadCoins(): Promise<void> {
    if (!this.wallet) return;
    const isRead = await this.coins.load(this.wallet.paymentAddress).catch(() => false);
    if (isRead && awaitsClick(this.snap)) await this.recompute();
  }

  setCatUtxo(cat: Cat21Holding | null): void {
    if (sameInput(cat, this.snap.catUtxo)) return;
    this.patch({ catUtxo: cat });
    this.inputChanged();
    void this.recompute();
  }

  setRecipientAddress(recipient: string | null): void {
    if (recipient === this.snap.recipientAddress) return;
    this.patch({ recipientAddress: recipient });
    this.inputChanged();
    void this.recompute();
  }

  /** The person changed something in the form. */
  private inputChanged(): void {
    this.exit.inputChanged();
    this.consents.inputChanged();
  }

  setFeeRate(rate: number): void {
    if (!isRelayableFeeRate(rate) || rate === this.snap.feeRate) return;
    this.patch({ feeRate: rate });
    this.inputChanged();
    void this.recompute();
  }

  setSelectedFundingUtxo(utxo: (TxnOutput & FundingPinContent) | null): void {
    if (sameSelection(this.snap.selectedFundingUtxo, utxo)) return;
    // A drop describes the PREVIOUS pick; the recompute decides the new one.
    this.patch({ selectedFundingUtxo: withShownContent(utxo, this.snap.fundingRecommendation), droppedSelection: null });
    this.inputChanged();
    void this.recompute();
  }

  /**
   * Opt-in cat-UTXO resize. A positive value GROWs (pad output 0 up to the
   * target: rescue a sub-dust cat, or self-provision a cold wallet) or
   * SHRINKs (trim a chunky cat, surplus self-funds the fee) — the builder
   * enforces the recipient's dust floor on any explicit target. null
   * restores the PRESERVE default (output 0 = the incoming cat value).
   */
  setTargetPostageSats(sats: number | null): void {
    if (sats !== null && (!Number.isFinite(sats) || sats <= 0)) return;
    if (sats === this.snap.targetPostageSats) return;
    this.patch({ targetPostageSats: sats });
    this.inputChanged();
    void this.recompute();
  }

  /**
   * The person's confirmations of `assetConsentRequest`: each one a ticked
   * checkbox. Empty withdraws them. A confirmation binds to the request it
   * was given for; a later change to what leaves needs a new one.
   */
  setAssetConsents(consents: ReadonlyArray<AssetConsent>): void {
    if (this.consents.set(consents)) this.exit.inputChanged();
    // A checkbox confirms the preview on the page, so no index is asked, unless a click has read the coins since.
    void this.recompute(this.previewReads.repeating());
  }
  private readonly consents = new GivenConsents();
  private readonly previewReads = new PreviewReads();
  /** When a failure on screen gives the form back. */
  private readonly exit = new ErrorExit();

  /**
   * Execute the transfer: build the real PSBT with the previewed funding + fee
   * and sign+broadcast via the wallet's internal `signTransfer` (input 0 = cat
   * at the ordinals address; funding inputs 1..N at the payment address).
   *
   * Do not call a setter between the user's click and this call; gate the
   * action on `previewUpToDate` instead. A setter there starts a new
   * recompute, and the call is refused as `FundingPreviewStaleError`.
   */
  async transfer(
    promptForSignedPsbt?: (unsigned: { base64: string; hex: string }) => Promise<string>,
  ): Promise<{ txId: string }> {
    refuseStalePreview(this.settledSeq, this.recomputeSeq, this.snap.selectedFundingUtxo, (failure) => this.patch({ ...failure }), this.changedThisTick);
    this.previewReads.clicked();
    // What this click finds out is shown only while the form is the one it was started from.
    const seq = this.recomputeSeq;
    const wallet = this.wallet;
    const cat = this.snap.catUtxo;
    const recipient = this.snap.recipientAddress;
    const feeRate = this.snap.feeRate;
    const sim = this.snap.simulation;

    if (!wallet) throw new Error('No wallet connected');
    if (!cat) throw new Error('No cat selected');
    if (!recipient) throw new Error('No recipient address');
    if (!feeRate) throw new Error('No fee rate set');
    if (!sim) {
      throw unfundedError(this.snap.resolvedFundingStatus, this.snap.fundingRecommendation, 'Insufficient funds for transfer at the current fee rate', this.previewError);
    }
    assertPinnedFundingResolved(
      this.snap.selectedFundingUtxo, sim.fundingUtxo, this.snap.fundingRecommendation, this.snap.fundingRequirementSats,
    );
    await assertPinnedContentFresh(this.snap.selectedFundingUtxo, this.deps.scan, this.snap.fundingRecommendation, () => void this.recompute());

    const { prompt: ask, failure, exported } = handOut(promptForSignedPsbt);
    let isWalletAsked = false;
    this.send.begin();
    this.exit.clear();
    this.patch({ state: 'transferring', ...NO_TX_FAILURE, successTxId: null });
    try {
      const { txId } = await this.signature.run(wallet, async (beforeSending) => {
        const params = this.paramsFor(wallet, cat, recipient, feeRate);
        const built = buildTransfer(params, sim.fundingUtxo, sim.feeSats, false);
        // Read again and check the built transaction: what leaves must be
        // confirmed as it is now, not as the preview saw it.
        consentedTransfer(params, await readCatUtxoForTransfer(this.deps.catUtxoContent, `${cat.txid}:${cat.vout}`, cat.catId), built.psbt);
        assertCatCoinUnspent(`${cat.txid}:${cat.vout}`, 'transfer');
        assertPickUnspent(sim.fundingUtxo, this.snap.fundingRecommendation);
        const signer = findSignerOrThrow(wallet.type);
        isWalletAsked = true;
        return firstValueFrom(
          signer.signTransfer({
            psbtBytes: built.psbt,
            ordinalsAddress: wallet.ordinalsAddress,
            paymentAddress: wallet.paymentAddress,
            fundingInputCount: 1,
            network: this.deps.network,
            broadcast: (txHex: string) => {
              beforeSending();
              this.patch({}); // `isSigned`
              this.send.sending(txHex);
              return from(sendUnlessOut(txHex, 'transfer', { send: (h) => this.deps.broadcast(h), txStatus: (id) => this.deps.txStatus(id) }));
            },
            promptForSignedPsbt: ask && ((unsigned) => from(ask(unsigned))),
          }),
        );
      });
      this.send.succeeded(txId, wallet.paymentAddress, { isShown: !sameWallet(this.wallet, wallet) });
      this.patch({ state: 'success', successTxId: txId });
      return { txId };
    } catch (err) {
      // Refused for what the coin carries now: the page shows that list, unconfirmed.
      const consentRequest = !isWalletAsked && err instanceof CatUtxoRefusedError ? err.consentRequest : null;
      if (consentRequest && seq !== this.recomputeSeq) {
        this.showCurrentForm();
        throw err;
      }
      const failed = executeFailure(err, failure);
      this.send.failed(err, failed, wallet.paymentAddress, exported());
      const nothingSent = exported() === null && !failureOutlivesWallet(failed);
      this.patch({
        state: 'error', ...failed, canRetryAsIs: retryAsIs({ failureCode: failed.failureCode, nothingSent }),
        ...(consentRequest ? { simulation: null, assetConsentRequest: consentRequest, assetConsentGiven: false } : {}),
      });
      if (consentRequest) this.consents.refused();
      this.exit.attemptFailed({ mayBeOut: failureOutlivesWallet(this.snap), coinGone: this.snap.failureCode === 'outpoint-spent' });
      // Another form of the page may have spent a coin of this list meanwhile.
      if (this.coins.isOutdated) void this.recompute();
      throw err;
    }
  }

  /**
   * A click was refused for a form that is no longer the one on the page: the
   * person changed something or left the wallet while the coin was read. That
   * list belongs to nothing on screen, so the form goes on as it is now. The
   * open click held back its state and what became of reading the coins, so they are read again.
   */
  private showCurrentForm(): void {
    this.patch({ state: this.wallet ? 'loading-utxos' : 'idle', ...NO_TX_FAILURE });
    if (this.wallet) void this.loadUtxos(this.wallet);
  }

  /**
   * Gives up a signature request whose wallet is no longer connected, for the
   * button next to `requestLeftOpen`. A signature that arrives later is thrown
   * away. `false` when there is nothing to give up, also once sending began.
   */
  abandonSignature(): boolean {
    return this.signature.abandon();
  }

  /**
   * Wipes the form and keeps the wallet. It leaves `feeRate` null: call `setFeeRate` again,
   * until then nothing is priced and the funding status stays `scanning`.
   */
  reset(): void {
    // After a transaction this page knows its coins no better than the server
    // does. After an unclear answer the list stays as it is: a second try then
    // as a rule spends the same coin, so at most one of the two goes through.
    const reread = this.snap.state === 'success' || this.coins.isOutdated ? this.wallet : null;
    this.exit.clear();
    this.patch({
      catUtxo: null, recipientAddress: null, feeRate: null, selectedFundingUtxo: null,
      targetPostageSats: null, simulation: null, catUtxoContent: null, assetConsentRequest: null, assetConsentGiven: true, ...NO_TX_FAILURE, successTxId: null,
      resolvedFundingUtxo: null, resolvedFundingStatus: 'scanning', droppedSelection: null,
      state: this.wallet ? 'ready' : 'idle',
      // A recompute still running belongs to the form that is gone: it checks no further coin and shows nothing.
      ...this.settle(++this.recomputeSeq),
    });
    if (reread) {
      this.coins.clear();
      void this.loadUtxos(reread);
    }
  }

  // --- internals ----------------------------------------------------------

  /**
   * Recompute the preview for the current inputs. `previewUpToDate` turns
   * false synchronously here, the moment an input changes, and true again in
   * the same patch that carries the result for those inputs (`settle`); the
   * execute method refuses while it is false.
   */
  private recompute(repeated: IndexPorts | null = null): Promise<void> {
    if (this.snap.previewUpToDate) this.patch({ previewUpToDate: false });
    this.changedThisTick = true;
    queueMicrotask(() => { this.changedThisTick = false; });
    return this.computePreview(repeated ?? this.previewReads.asking(this.deps));
  }

  /**
   * Mark the preview current when `seq` is still the newest recompute: spread
   * into the patch that carries its result. A `preview-stale` refusal from a
   * click during the recompute is cleared with it.
   */
  private settle(seq: number): { previewUpToDate?: true } {
    if (seq !== this.recomputeSeq) return {};
    this.settledSeq = seq;
    this.previewReads.isShown();
    if (this.snap.failureCode === 'preview-stale') this.patch(NO_TX_FAILURE);
    return { previewUpToDate: true };
  }

  private async computePreview(reads: IndexPorts): Promise<void> {
    const seq = ++this.recomputeSeq;
    const wallet = this.wallet;
    const feeRate = this.snap.feeRate;
    const cat = this.snap.catUtxo;
    const recipient = this.snap.recipientAddress;
    if (!wallet || !feeRate || !cat || !recipient || (this.utxos.length === 0 && !this.utxosRead)) {
      // Read-and-empty is a verdict; a missing input is no verdict.
      const measuredEmpty = this.utxosRead && this.utxos.length === 0;
      this.patch({
        simulation: null, catUtxoContent: null, assetConsentRequest: null, assetConsentGiven: true, fundingRecommendation: measuredEmpty ? INSUFFICIENT_RECOMMENDATION : EMPTY_RECOMMENDATION, candidateFees: [], fundingRequirementSats: 0, fundingPreferredSats: 0,
        resolvedFundingUtxo: null, resolvedFundingStatus: measuredEmpty ? 'insufficient' : 'scanning',
        // The price is not known yet, so the sentence names no amount.
        insufficientFunds: measuredEmpty && wallet ? insufficientFunds({ action: 'transfer', candidates: [], requiredSats: null, paymentAddress: wallet.paymentAddress }) : null,
        droppedSelection: null,
        ...this.settle(seq),
      });
      return;
    }
    // The snapshot answer is now stale. `state` stays 'ready' through this
    // window, so it is the wrong thing to gate a CTA on.
    if (this.snap.resolvedFundingStatus !== 'scanning') {
      this.patch({ resolvedFundingStatus: 'scanning' });
    }
    let sim: TransferSimulationResult;
    try {
      sim = await simulateTransfer(
        this.paramsFor(wallet, cat, recipient, feeRate),
        { utxos: this.utxosPort(), scan: scanWhile(reads.scan, () => seq === this.recomputeSeq), catUtxoContent: reads.catUtxoContent },
      );
    } catch (err) {
      if (seq !== this.recomputeSeq) return;
      // Keep the REASON and make it REACHABLE. An empty recommendation renders
      // as a disabled control and the page then says "not enough Bitcoin, add
      // funds" for what is a code or network fault, so the user tops up an
      // address that was never the problem. Consumers gate their banner on
      // `state === 'error'`, so the message has to travel with the state.
      this.previewError = err;
      const consentRequest = err instanceof CatUtxoRefusedError ? err.consentRequest : null;
      this.patch({ simulation: null, catUtxoContent: null,
        assetConsentRequest: consentRequest, assetConsentGiven: consentRequest === null,
        fundingRecommendation: EMPTY_RECOMMENDATION, candidateFees: [],
        fundingRequirementSats: 0, fundingPreferredSats: 0,
        resolvedFundingUtxo: null, resolvedFundingStatus: null, droppedSelection: null,
        ...this.settle(seq),
        ...this.exit.previewFailed({ ...catUtxoAwareFailure(err, previewFailure, `Could not price the funding coins: ${errorMessage(err)}`), state: 'error' as const }),
      });
      return;
    }
    if (seq !== this.recomputeSeq) return; // a newer input superseded this run
    this.patch({
      ...this.exit.previewWorked(),
      fundingRecommendation: liftRecommendationByOutpoint(sim.recommendation, this.utxos),
      catUtxoContent: sim.catUtxoContent,
      assetConsentRequest: sim.assetConsentRequest,
      assetConsentGiven: sim.assetConsentRequest === null || consentGiven(sim.assetConsentRequest, this.consents.given),
      candidateFees: sim.candidateFees,
      fundingRequirementSats: sim.fundingRequirementSats,
      fundingPreferredSats: sim.fundingPreferredSats,
      resolvedFundingUtxo: sim.fundingUtxo,
      resolvedFundingStatus: sim.status,
      insufficientFunds: sim.insufficientFunds,
      droppedSelection: sim.droppedSelection,
      ...this.settle(seq),
      // `asset-notice` is a PROCEED state: the plan is built and the coin is
      // chosen, the caller's obligation is to name what sits on it. Withholding
      // the summary here would leave a consumer with a buildable transaction it
      // cannot render, which reads on screen as a disabled control with nothing
      // explaining it. `ready` and `asset-notice` both carry a plan; only
      // `expert-required` and `insufficient` do not.
      simulation:
        (sim.status === 'ready' || sim.status === 'asset-notice') && sim.fundingUtxo && sim.feeSats != null && sim.vsize != null && sim.absorbedSubDustSats != null
          ? { vsize: sim.vsize, feeSats: sim.feeSats, absorbedSubDustSats: sim.absorbedSubDustSats, changeSats: sim.changeSats ?? 0, fundingUtxo: sim.fundingUtxo, catOutputSats: sim.catOutputSats ?? this.snap.catUtxo!.value }
          : null,
    });
  }

  private paramsFor(
    wallet: TransferWalletContext,
    cat: Cat21Holding,
    recipient: string,
    feeRate: number,
  ): TransferCoreParams {
    return {
      walletType: wallet.type,
      network: this.deps.network,
      ordinalsPublicKey: hex.decode(wallet.ordinalsPublicKey),
      ordinalsAddress: wallet.ordinalsAddress,
      paymentPublicKey: hex.decode(wallet.paymentPublicKey),
      paymentAddress: wallet.paymentAddress,
      catUtxo: { txid: cat.txid, vout: cat.vout, value: cat.value },
      expectedCatId: cat.catId,
      recipientAddress: recipient,
      feeRatePerVbyte: feeRate,
      selectedFundingUtxo: this.snap.selectedFundingUtxo ? toCoreFundingPin(this.snap.selectedFundingUtxo) : undefined,
      fundingTopology: resolveFundingTopology(this.deps.fundingTopology, wallet),
      targetPostageSats: this.snap.targetPostageSats ?? undefined,
      assetConsents: this.consents.given,
    };
  }

  /* jscpd:ignore-end */

  private utxosPort() {
    return makeUtxosPort(this.utxos);
  }

  /**
   * Every write goes through here. The failure fields are written together,
   * by the function that names the failure's kind (`TxFailurePatch`), never as
   * a bare `errorMessage`.
   */
  private patch(next: Omit<Partial<TransferSnapshot>, keyof TxFailureSnapshotFields> & TxFailurePatch): void {
    if (next.successTxId === null) this.send.leave();
    if (next.assetConsentRequest !== undefined) this.consents.asked(next.assetConsentRequest ? [next.assetConsentRequest] : []);
    next = withConsentStale(next, this.consents.given);
    this.store.patch(this.signature.hold(withInsufficientFunds(next, payerOf(this.wallet, this.deps.network, next.fundingRequirementSats ?? null))));
    this.watch.follow(this.snap);
  }
}

