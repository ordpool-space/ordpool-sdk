import { insufficientFunds, payerOf, withInsufficientFunds, type InsufficientFunds } from '../cat21-fee/insufficient-funds.js';
import { OpenSignature, type OpenSignatureFields } from '../cat21-core/open-signature.js';
import { firstValueFrom, from } from 'rxjs';
import {
  assertBidAcceptable,
  catUtxoAwareFailure,
  preSignFailure,
  CatUtxoRefusedError,
  namedCoinContentOf,
  type CatUtxoContent,
  type CatUtxoContentPort,
  type NamedCoinContent,
} from '../cat21-core/cat-utxo-content.js';
import type { CatId } from '../cat21-core/cat-id.js';
import type { InscriptionId } from '../cat21-core/inscription-id.js';
import { base64, hex } from '@scure/base';

import { buildBid, CreateBidCoreParams, CreateBidStatus, simulateCreateBid } from '../cat21-core/create-bid.core.js';
import { DroppedSelection, FundingPinContent } from '../cat21-core/select-funding.js';
import { ContentScanPort, CoreFundingUtxo } from '../cat21-core/ports.js';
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
import { BidTargetCat } from './cat21-bid.types.js';
import { finalizeBidBuyerInputs } from './finalize-bid-buyer-inputs.js';
import type { TxChainStatus } from '../inscribe/inscribe-history.js';
import { OwnSpendWatch, PaymentCoins } from '../cat21-core/own-spends.js';
import { adoptKeptSpends } from '../history/kept-spends.js';
import type { WalletHistoryStores } from '../history/wallet-history-store.js';
import { errorMessage } from '../wallet/wallet-error.js';
import { isRelayableFeeRate } from '../cat21-fee/min-relay-fee.js';
import { TxFailurePatch, TxFailureSnapshotFields, NO_TX_FAILURE, coinsUnavailableFailure, failureOutlivesWallet, previewFailure, sendFailure } from '../cat21-broadcast/tx-failure-message.js';
import { PreviewSnapshotFields, refuseStalePreview, sameInput } from '../cat21-core/orchestrator-support.js';
import { unfundedError } from '../cat21-core/coin-details.js';
import { awaitsClick, readsAgainAsIs, retryAsIs, type RetrySnapshotFields } from '../cat21-core/awaits-click.js';
import { ErrorExit } from '../cat21-core/error-exit.js';

/**
 * FRAMEWORK-AGNOSTIC high-level create-bid (buyer bid) API. Plain class.
 * Owns the bid state machine + safe-auto funding pick (via
 * `selectFunding`'s force-scan inside `simulateCreateBid`), reuses
 * `create-bid.core`'s `buildBid` (no duplication), and buyer-signs via the
 * internal `signer.signBidCreatePsbt`. This flow produces a bid ARTIFACT
 * (a buyer-signed PSBT the seller later accepts) — it does NOT broadcast.
 * State ships through a plain `subscribe(listener)` callback.
 */

export type CreateBidOrchestratorState =
  | 'idle' | 'loading-utxos' | 'ready' | 'creating' | 'success' | 'error';

export interface CreateBidWalletContext {
  type: KnownOrdinalWalletType;
  /** Buyer's ordinals address — where the cat lands (default receive address). */
  ordinalsAddress: string;
  paymentAddress: string;
  /** hex-encoded payment public key (funds the bid + signs the buyer inputs). */
  paymentPublicKey: string;
}

export interface CreateBidOrchestratorDeps {
  getUtxos(paymentAddress: string): Promise<TxnOutput[]>;
  /** Where the node has a transaction. Asked about those this page sent, so that a bid is not funded with a coin one of them spends. */
  txStatus(txid: string): Promise<TxChainStatus>;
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
  /**
   * Where the page keeps what was minted and inscribed: a coin spent there
   * before the page was loaded is not offered again. Null when it keeps nothing.
   */
  history: WalletHistoryStores | null;
  network: Network;
}

export interface CreateBidSimulationView {
  /** The buyer's bid transaction vsize, measured from the build the fee is priced on. */
  vsize: number;
  feeSats: number;
  /** What the fee pays over the rate, the same figure as `buyerFundingUtxo`'s row in `candidateFees`. */
  absorbedSubDustSats: number;
  changeSats: number;
  buyerFundingUtxo: CoreFundingUtxo;
}

/** The buyer-signed bid — bare base64/hex to share anywhere (bids are public). */
export interface BidArtifact {
  base64: string;
  hex: string;
}

export interface CreateBidSnapshot extends TxFailureSnapshotFields, RetrySnapshotFields, PreviewSnapshotFields, OpenSignatureFields {
  state: CreateBidOrchestratorState;
  targetCat: BidTargetCat | null;
  priceSats: number | null;
  sellerPaymentAddress: string | null;
  buyerReceiveAddress: string | null;
  feeRate: number | null;
  /**
   * The pinned coin, with what was shown on it when it was chosen (`bucket`,
   * `assets`, filled from the recommendation when the caller passed a bare
   * coin). A later scan finding more on it drops the pin as `contents-changed`.
   */
  selectedFundingUtxo: (TxnOutput & FundingPinContent) | null;
  // Candidates are lifted to the consumer's TxnOutput domain (carrying `status`,
  // `transactionHex`, …) so a picker UI renders them directly.
  fundingRecommendation: FundingRecommendation<TxnOutput & AnnotatedFundingUtxo>;
  simulation: CreateBidSimulationView | null;
  /**
   * Everything on the seller's UTXO, wherever on it each sits, from the last
   * preview (`CatUtxoContent.assets`): the list the buyer names in
   * `setExpectedNames`. Kept when the preview refuses the names
   * (`CatUtxoRefusedError.content`), so the page shows what is on the coin
   * next to the refusal. Null until a preview has read it, and after a read
   * that failed. An agent reads the same field.
   */
  catUtxoContent: CatUtxoContent | null;
  /**
   * The cats the bid names, by cat id (`CreateBidCoreParams.expectedCatIds`).
   * Null until set; the preview then only reads the UTXO, and `createBid()`
   * refuses.
   */
  expectedCatIds: readonly CatId[] | null;
  /** The ord inscriptions the bid names, by inscription id; null until set, like `expectedCatIds`. */
  expectedInscriptionIds: readonly InscriptionId[] | null;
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
  resolvedFundingStatus: CreateBidStatus | null;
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
  bid: BidArtifact | null;
}

const EMPTY_RECOMMENDATION = emptyRecommendation<TxnOutput & AnnotatedFundingUtxo>();
const INSUFFICIENT_RECOMMENDATION = insufficientRecommendation<TxnOutput & AnnotatedFundingUtxo>();

export class Cat21CreateBidOrchestrator {
  /* jscpd:ignore-start -- per-operation orchestrator state and operational body, deliberately
     mirrored across the mint / transfer / bid / inscribe orchestrators: the same shape of
     held state plus setters, setWallet / loadUtxos, recompute and the operation method, each
     driving its own per-operation snapshot and core flow (bid derives its fee from
     changeSats, a distinct shape). Per the typed-triple rule these are parallel public
     surfaces, not a shared base. The shared reactive plumbing is in orchestrator-support. */
  private wallet: CreateBidWalletContext | null = null;
  private readonly signature = new OpenSignature(() => this.wallet, 'published');
  private readonly coins: PaymentCoins<TxnOutput>;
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
  private readonly store = new SnapshotStore<CreateBidSnapshot>({
    state: 'idle',
    requestLeftOpen: null,
    isSigned: false,
    targetCat: null,
    priceSats: null,
    sellerPaymentAddress: null,
    buyerReceiveAddress: null,
    feeRate: null,
    selectedFundingUtxo: null,
    fundingRecommendation: EMPTY_RECOMMENDATION,
    simulation: null, catUtxoContent: null, expectedCatIds: null, expectedInscriptionIds: null,
    candidateFees: [],
    fundingRequirementSats: 0,
    fundingPreferredSats: 0,
    resolvedFundingUtxo: null,
    previewUpToDate: false,
    resolvedFundingStatus: 'scanning', insufficientFunds: null,
    droppedSelection: null,
    bid: null,
    errorMessage: null,
    userMessage: null,
    userMessageCounts: [],
    failureCode: null,
    canRetryAsIs: false,
  }, (hasAudience) => this.watch.setAudience(hasAudience));
  /** Current snapshot; writes go only through `patch`. */
  private get snap(): CreateBidSnapshot {
    return this.store.snapshot;
  }

  constructor(private readonly deps: CreateBidOrchestratorDeps) {
    this.coins = new PaymentCoins({
      getUtxos: (address) => deps.getUtxos(address),
      txStatus: (txid) => deps.txStatus(txid),
      adoptKept: () => adoptKeptSpends(deps.history, deps.network),
    });
    this.watch = new OwnSpendWatch({ network: deps.network, txStatus: (txid) => deps.txStatus(txid), doubted: () => this.coins.doubted, reload: () => this.reloadCoins() });
  }

  getSnapshot(): CreateBidSnapshot {
    return this.store.snapshot;
  }

  subscribe(listener: (s: CreateBidSnapshot) => void): () => void {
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

  async setWallet(wallet: CreateBidWalletContext | null): Promise<void> {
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
        targetCat: null, expectedCatIds: null, expectedInscriptionIds: null, priceSats: null, sellerPaymentAddress: null,
        buyerReceiveAddress: wallet?.ordinalsAddress ?? null,
        selectedFundingUtxo: null, droppedSelection: null, bid: null, ...failure,
      });
    }
    if (!wallet) {
      this.coins.clear();
      this.patch({
        simulation: null, catUtxoContent: null, fundingRecommendation: EMPTY_RECOMMENDATION, candidateFees: [], fundingRequirementSats: 0, fundingPreferredSats: 0,
        resolvedFundingUtxo: null, resolvedFundingStatus: 'scanning',
        ...(keepsFailure ? {} : { state: 'idle' as const }),
      });
      return;
    }
    await this.loadUtxos(wallet);
  }

  private async loadUtxos(wallet: CreateBidWalletContext): Promise<void> {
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

  setTargetCat(cat: BidTargetCat | null): void {
    if (sameInput(cat, this.snap.targetCat)) return;
    this.patch({ targetCat: cat });
    this.exit.inputChanged();
    void this.recompute();
  }
  /**
   * Name everything the bid is for (ord's repeatable `--inscription`, as two
   * lists): every cat on the seller's UTXO, bonus cats included, by cat id,
   * and every ord inscription on it, by inscription id, usually the
   * `catUtxoContent.assets` the buyer confirmed. A lockTime-21 reveal is a cat
   * and an inscription and goes in both lists. Null clears both.
   */
  setExpectedNames(names: NamedCoinContent | null): void {
    const next = {
      expectedCatIds: names ? [...names.catIds] : null,
      expectedInscriptionIds: names ? [...names.inscriptionIds] : null,
    };
    const { expectedCatIds, expectedInscriptionIds } = this.snap;
    if (sameInput(next, { expectedCatIds, expectedInscriptionIds })) return;
    this.patch(next);
    this.exit.inputChanged();
    void this.recompute();
  }
  setPriceSats(price: number): void {
    // Floor to whole sats: a fractional price reaches BigInt(price + value) in
    // the bid builder, which throws RangeError on a non-integer.
    const p = Math.floor(price);
    if (!Number.isFinite(price) || p <= 0 || p === this.snap.priceSats) return;
    this.patch({ priceSats: p });
    this.exit.inputChanged();
    void this.recompute();
  }
  setSellerPaymentAddress(addr: string | null): void {
    if (addr === this.snap.sellerPaymentAddress) return;
    this.patch({ sellerPaymentAddress: addr });
    this.exit.inputChanged();
    void this.recompute();
  }
  setBuyerReceiveAddress(addr: string | null): void {
    if (addr === this.snap.buyerReceiveAddress) return;
    this.patch({ buyerReceiveAddress: addr });
    this.exit.inputChanged();
    void this.recompute();
  }
  setFeeRate(rate: number): void {
    if (!isRelayableFeeRate(rate) || rate === this.snap.feeRate) return;
    this.patch({ feeRate: rate });
    this.exit.inputChanged();
    void this.recompute();
  }
  setSelectedFundingUtxo(utxo: (TxnOutput & FundingPinContent) | null): void {
    if (sameSelection(this.snap.selectedFundingUtxo, utxo)) return;
    // A drop describes the PREVIOUS pick; the recompute decides the new one.
    this.patch({ selectedFundingUtxo: withShownContent(utxo, this.snap.fundingRecommendation), droppedSelection: null });
    this.exit.inputChanged();
    void this.recompute();
  }

  /** When a failure on screen gives the form back. */
  private readonly exit = new ErrorExit();

  /**
   * Build + buyer-sign the bid PSBT (the artifact). No broadcast — the seller
   * accepts + broadcasts later. `bid` on success carries the shareable base64/hex.
   *
   * Do not call a setter between the user's click and this call; gate the
   * action on `previewUpToDate` instead. A setter there starts a new
   * recompute, and the call is refused as `FundingPreviewStaleError`.
   */
  async createBid(
    promptForSignedPsbt?: (unsigned: { base64: string; hex: string }) => Promise<string>,
  ): Promise<BidArtifact> {
    refuseStalePreview(this.settledSeq, this.recomputeSeq, this.snap.selectedFundingUtxo, (failure) => this.patch({ ...failure }), this.changedThisTick);
    const params = this.params();
    const wallet = this.wallet;
    const sim = this.snap.simulation;
    if (!params || !wallet) throw new Error(this.missingInputError());
    const names = namedCoinContentOf(params);
    if (!names) throw new Error('No cats or inscriptions named for the seller UTXO');
    if (!sim) {
      throw unfundedError(this.snap.resolvedFundingStatus, this.snap.fundingRecommendation, 'Insufficient funds for bid at the current price + fee rate', this.previewError);
    }
    assertPinnedFundingResolved(
      this.snap.selectedFundingUtxo, sim.buyerFundingUtxo, this.snap.fundingRecommendation, this.snap.fundingRequirementSats,
    );
    await assertPinnedContentFresh(this.snap.selectedFundingUtxo, this.deps.scan, this.snap.fundingRecommendation, () => void this.recompute());
    // The cat's coin is read again right before the buyer signs: since the
    // preview it may have been spent, and a bid on it could never be accepted.
    try {
      await assertBidAcceptable(this.deps.catUtxoContent, `${params.targetCat.txid}:${params.targetCat.vout}`, names, 'create-bid');
    } catch (err) {
      this.exit.clear();
      const failed = preSignFailure(err, previewFailure, `Could not read the cat's coin: ${errorMessage(err)}`);
      this.patch({ ...this.exit.previewFailed({ state: 'error' as const, ...failed }), canRetryAsIs: readsAgainAsIs({ failureCode: failed.failureCode, isWalletAsked: false }) });
      throw err;
    }

    this.exit.clear();
    this.patch({ state: 'creating', ...NO_TX_FAILURE, bid: null });
    try {
      const bid = await this.signature.run(wallet, async (beforeHandingOut) => {
        const built = buildBid(params, sim.buyerFundingUtxo, sim.feeSats, false);
        assertPickUnspent(sim.buyerFundingUtxo, this.snap.fundingRecommendation);
        const signer = findSignerOrThrow(params.walletType);
        const walletSignedPsbtBytes = await firstValueFrom(
          signer.signBidCreatePsbt({
            psbtBytes: built.psbt,
            paymentAddress: params.paymentAddress,
            fundingInputCount: 1,
            network: this.deps.network,
            promptForSignedPsbt: promptForSignedPsbt
              ? (unsigned) => from(promptForSignedPsbt(unsigned))
              : undefined,
          }),
        );
        const signedPsbtBytes = finalizeBidBuyerInputs(walletSignedPsbtBytes, built.psbt);
        const signedBid: BidArtifact = {
          base64: base64.encode(signedPsbtBytes),
          hex: hex.encode(signedPsbtBytes),
        };
        assertPickUnspent(sim.buyerFundingUtxo, this.snap.fundingRecommendation);
        beforeHandingOut();
        this.patch({}); // `isSigned`
        return signedBid;
      });
      this.patch({ state: 'success', bid });
      return bid;
    } catch (err) {
      const failed = executeFailure(err, sendFailure);
      this.patch({ state: 'error', ...failed, canRetryAsIs: retryAsIs({ failureCode: failed.failureCode, nothingSent: true }) });
      // The SDK sends no bid, so nothing of it can be out.
      this.exit.attemptFailed({ mayBeOut: false, coinGone: this.snap.failureCode === 'outpoint-spent' });
      // Another form of the page may have spent a coin of this list meanwhile.
      if (this.coins.isOutdated) void this.recompute();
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
      targetCat: null, expectedCatIds: null, expectedInscriptionIds: null, priceSats: null, sellerPaymentAddress: null,
      buyerReceiveAddress: this.wallet?.ordinalsAddress ?? null,
      feeRate: null, selectedFundingUtxo: null, simulation: null, catUtxoContent: null, bid: null, ...NO_TX_FAILURE,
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
  private recompute(): Promise<void> {
    if (this.snap.previewUpToDate) this.patch({ previewUpToDate: false });
    this.changedThisTick = true;
    queueMicrotask(() => { this.changedThisTick = false; });
    return this.computePreview();
  }

  /**
   * Mark the preview current when `seq` is still the newest recompute: spread
   * into the patch that carries its result. A `preview-stale` refusal from a
   * click during the recompute is cleared with it.
   */
  private settle(seq: number): { previewUpToDate?: true } {
    if (seq !== this.recomputeSeq) return {};
    this.settledSeq = seq;
    if (this.snap.failureCode === 'preview-stale') this.patch(NO_TX_FAILURE);
    return { previewUpToDate: true };
  }

  private async computePreview(): Promise<void> {
    const seq = ++this.recomputeSeq;
    const params = this.params();
    if (!params) {
      // Read-and-empty is a verdict whatever inputs are still missing.
      const measuredEmpty = this.utxosRead && this.utxos.length === 0;
      this.patch({
        simulation: null, catUtxoContent: null, fundingRecommendation: measuredEmpty ? INSUFFICIENT_RECOMMENDATION : EMPTY_RECOMMENDATION, candidateFees: [], fundingRequirementSats: 0, fundingPreferredSats: 0,
        resolvedFundingUtxo: null, resolvedFundingStatus: measuredEmpty ? 'insufficient' : 'scanning',
        // The price is not known yet, so the sentence names no amount.
        insufficientFunds: measuredEmpty && this.wallet ? insufficientFunds({ action: 'create-bid', candidates: [], requiredSats: null, paymentAddress: this.wallet.paymentAddress }) : null,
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
    try {
      const sim = await simulateCreateBid(params, { utxos: this.utxosPort(), scan: scanWhile(this.deps.scan, () => seq === this.recomputeSeq), catUtxoContent: this.deps.catUtxoContent });
      if (seq !== this.recomputeSeq) return; // a newer input superseded this run
      this.patch({
        ...this.exit.previewWorked(),
        fundingRecommendation: liftRecommendationByOutpoint(sim.recommendation, this.utxos),
        catUtxoContent: sim.catUtxoContent,
        candidateFees: sim.candidateFees,
        fundingRequirementSats: sim.fundingRequirementSats,
        fundingPreferredSats: sim.fundingPreferredSats,
        resolvedFundingUtxo: sim.buyerFundingUtxo,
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
          (sim.status === 'ready' || sim.status === 'asset-notice') && sim.buyerFundingUtxo && sim.feeSats != null && sim.vsize != null && sim.absorbedSubDustSats != null
            ? { vsize: sim.vsize, feeSats: sim.feeSats, absorbedSubDustSats: sim.absorbedSubDustSats, changeSats: sim.changeSats ?? 0, buyerFundingUtxo: sim.buyerFundingUtxo }
            : null,
      });
    } catch (err) {
      if (seq !== this.recomputeSeq) return;
      // Keep the REASON and make it REACHABLE. An empty recommendation renders
      // as a disabled control and the page then says "not enough Bitcoin, add
      // funds" for what is a code or network fault, so the user tops up an
      // address that was never the problem. Consumers gate their banner on
      // `state === 'error'`, so the message has to travel with the state.
      this.previewError = err;
      this.patch({ simulation: null, catUtxoContent: err instanceof CatUtxoRefusedError ? err.content : null,
        fundingRecommendation: EMPTY_RECOMMENDATION, candidateFees: [],
        fundingRequirementSats: 0, fundingPreferredSats: 0,
        resolvedFundingUtxo: null, resolvedFundingStatus: null, droppedSelection: null,
        ...this.settle(seq),
        ...this.exit.previewFailed({ ...catUtxoAwareFailure(err, previewFailure, `Could not price the funding coins: ${errorMessage(err)}`), state: 'error' as const }),
      });
    }
  }

  /** Build the core params, or null when a required input is missing. */
  private params(): CreateBidCoreParams | null {
    const w = this.wallet;
    const { targetCat, expectedCatIds, expectedInscriptionIds, priceSats, sellerPaymentAddress, buyerReceiveAddress, feeRate, selectedFundingUtxo } = this.snap;
    if (!w || !targetCat || !priceSats || !sellerPaymentAddress || !buyerReceiveAddress || !feeRate) return null;
    return {
      walletType: w.type,
      network: this.deps.network,
      paymentPublicKey: hex.decode(w.paymentPublicKey),
      paymentAddress: w.paymentAddress,
      buyerReceiveAddress,
      sellerPaymentAddress,
      targetCat: { txid: targetCat.txid, vout: targetCat.vout, value: targetCat.value, scriptPubKey: targetCat.scriptPubKey },
      expectedCatIds,
      expectedInscriptionIds,
      priceSats,
      feeRatePerVbyte: feeRate,
      selectedFundingUtxo: selectedFundingUtxo ? toCoreFundingPin(selectedFundingUtxo) : undefined,
      fundingTopology: resolveFundingTopology(this.deps.fundingTopology, w),
    };
  }

  private missingInputError(): string {
    if (!this.wallet) return 'No wallet connected';
    if (!this.snap.targetCat) return 'No target cat selected';
    if (!this.snap.sellerPaymentAddress) return 'No seller payment address';
    if (!this.snap.priceSats) return 'No price set';
    if (!this.snap.buyerReceiveAddress) return 'No buyer receive address';
    return 'No fee rate set';
  }

  private utxosPort() {
    return makeUtxosPort(this.utxos);
  }

  /* jscpd:ignore-end */

  /**
   * Every write goes through here. The failure fields are written together,
   * by the function that names the failure's kind (`TxFailurePatch`), never as
   * a bare `errorMessage`.
   */
  private patch(next: Omit<Partial<CreateBidSnapshot>, keyof TxFailureSnapshotFields> & TxFailurePatch): void {
    this.store.patch(this.signature.hold(withInsufficientFunds(next, payerOf(this.wallet, this.deps.network, next.fundingRequirementSats ?? null))));
    this.watch.follow(this.snap);
  }
}

