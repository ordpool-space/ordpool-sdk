import { coinReaderOf } from '../inscribe/amount-back.js';
import { sendUnlessOut } from '../cat21-broadcast/send-unless-out.js';
import type { TxChainStatus } from '../inscribe/inscribe-history.js';
import { insufficientFunds, payerOf, withInsufficientFunds, type InsufficientFunds } from '../cat21-fee/insufficient-funds.js';
import { OpenSignature, type OpenSignatureFields } from '../cat21-core/open-signature.js';
import { landingInfoFields, type ToldSentence } from '../cat21-core/asset-names.js';
import { firstValueFrom, from } from 'rxjs';
import { hex } from '@scure/base';

import { ContentScanPort, CoreFundingUtxo } from '../cat21-core/ports.js';
import { IndexPorts, PreviewReads } from '../cat21-core/preview-reads.js';
import { assertPickUnspent, assertPinnedContentFresh, executeFailure, makeUtxosPort, sameSelection, scanWhile, SnapshotStore, toCoreFundingPin, toCoreFundingUtxo, withShownContent } from '../cat21-core/orchestrator-support.js';
import { consentedMint, MintCoreParams, previewMint, MintStatus } from '../cat21-core/mint.core.js';
import { actionInputRefusalOf, type ActionInputRefusal } from '../inscribe/action-input-check.js';
import { type AssetConsent, type AssetConsentRequest } from '../cat21-core/asset-consent.js';
import type { CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import { consentRequestsOf, landingInfoOf } from '../inscribe/inscribe-asset-consent.js';
import { InscribeInputError } from '../inscribe/inscribe-errors.js';
import { DroppedSelection, FundingPinContent, recommendedUsable, resolveFundingPick } from '../cat21-core/select-funding.js';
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
import { CandidateFeeRow, outpointKey } from '../cat21-fee/candidate-fees.js';
import { sameWallet } from '../wallet/wallet-identity.js';
import { CAT21_POSTAGE_SATS } from '../cat21-protocol/cat21-postage.js';
import { Network } from '../network.js';
import { findSignerOrThrow } from '../wallet/signers/index.js';
import { signsOutsideTheBrowser, type KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { createTransaction } from './cat21.service.helper.js';
import { MintBeforeConnectEstimate, estimateMintBeforeConnect } from './mint-pre-connect-estimate.js';
import { TxnOutput } from './cat21.service.types.js';
import { OwnSpendWatch, PaymentCoins } from '../cat21-core/own-spends.js';
import { adoptKeptSpends } from '../history/kept-spends.js';
import { errorMessage } from '../wallet/wallet-error.js';
import { isRelayableFeeRate } from '../cat21-fee/min-relay-fee.js';
import { sendCatMint } from '../history/send-cat-mint.js';
import type { WalletHistoryStores } from '../history/wallet-history-store.js';
import { handOut } from '../cat21-broadcast/hand-out.js';
import { OneSend } from '../history/one-send.js';
import type { OpenSends } from '../history/open-sends.js';
import { TxFailurePatch, TxFailureSnapshotFields, NO_TX_FAILURE, coinsUnavailableFailure, failureOutlivesWallet, previewFailure } from '../cat21-broadcast/tx-failure-message.js';
import { PreviewSnapshotFields, refuseStalePreview } from '../cat21-core/orchestrator-support.js';
import { unfundedError } from '../cat21-core/coin-details.js';
import { awaitsClick, retryAsIs, type RetrySnapshotFields } from '../cat21-core/awaits-click.js';
import { ErrorExit } from '../cat21-core/error-exit.js';
import { GivenConsents } from '../cat21-core/given-consents.js';

/**
 * High-level mint API. Plain class, no signals. The SDK owns this
 * orchestration; a consumer IMPORTS it ready-made and binds its
 * `subscribe(listener)` callback to whatever reactivity it uses in ONE line
 * (`orch.subscribe(s => sig.set(s))`). The orchestrator wires wallet-backed
 * signing internally (the signer registry) and the fee/selection/build logic
 * (the shared helpers + the force-scanning `selectFunding`); the consumer
 * supplies only the I/O it owns (electrs/ord/broadcast) as the
 * `MintOrchestratorDeps` callbacks and the connected wallet via `setWallet`.
 */

/** State machine the UI branches on. */
export type MintOrchestratorState =
  | 'idle' | 'loading-utxos' | 'ready' | 'minting' | 'success' | 'error';

/** One row in the per-UTXO simulation grid (the expert picker). */
/**
 * What a picker row shows about one coin.
 *
 * The built `Transaction` is deliberately absent. Nothing reads it — not this
 * package, not any consumer — and retaining one per coin means a full
 * Transaction object for every UTXO in the wallet, rebuilt on every recompute.
 */
export interface UtxoSimulationView {
  vsize: number;
  /** Realised miner fee, sub-dust absorb included. */
  finalTransactionFee: bigint;
  /** The cat output a mint creates. */
  amountToRecipient: bigint;
  singleInputAmount: bigint;
  changeAmount: bigint;
}

export interface UtxoSimulationRow {
  utxo: TxnOutput;
  simulation: UtxoSimulationView | null;
  insufficient: boolean;
}

/** The connected wallet's addresses + type; the consumer supplies it. */
export interface MintWalletContext {
  type: KnownOrdinalWalletType;
  ordinalsAddress: string;
  paymentAddress: string;
  /** hex-encoded payment public key. */
  paymentPublicKey: string;
}

/** I/O the orchestrator delegates to the consumer's infra — all plain async. */
export interface MintOrchestratorDeps {
  /**
   * What the page sent and still looks after: one object per loaded page,
   * given to every flow on it and shown in one place that every view has.
   */
  openSends: OpenSends;
  /** Spendable UTXOs at the payment address (electrs). */
  getUtxos(paymentAddress: string): Promise<TxnOutput[]>;
  /** Content classification for the force-scan funding safety (ord + cat21-ord). */
  scan: ContentScanPort;
  /**
   * Where each cat and inscription sits on the funding coin, so a new cat
   * going onto a sat that already carries one is stated
   * (`readFundingLanding`). `UtxoContentScanner` implements it.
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
  /** Broadcast a signed tx hex; resolves to the txid. */
  broadcast(signedTxHex: string): Promise<string>;
  /** Where a transaction is (`esploraTxStatus`). Asked when a coin is already spent: a wallet outside the browser may have sent the transaction itself. */
  txStatus(txid: string): Promise<TxChainStatus>;
  /** Where the page keeps what was minted and inscribed. Every signed mint goes in before it is sent. */
  history: WalletHistoryStores;
  network: Network;
}

/** Everything a consumer template needs, emitted on every state change. */
export interface MintSnapshot extends TxFailureSnapshotFields, RetrySnapshotFields, PreviewSnapshotFields, OpenSignatureFields {
  state: MintOrchestratorState;
  feeRate: number | null;
  /**
   * The pinned coin, with what was shown on it when it was chosen (`bucket`,
   * `assets`, filled from the recommendation when the caller passed a bare
   * coin). A later scan finding more on it drops the pin as `contents-changed`.
   */
  selectedUtxo: (TxnOutput & FundingPinContent) | null;
  fundingRecommendation: FundingRecommendation<TxnOutput & AnnotatedFundingUtxo>;
  /**
   * False when the recommended coin is refused outright by the landing check
   * (its `landingRefusal.kind` is 'hard'): it stays the recommendation for
   * want of another, but a page never shows it as the best fit. True otherwise.
   */
  recommendedUsable: boolean;
  simulations: UtxoSimulationRow[];
  /**
   * What each candidate coin would cost as the funding input, on the same
   * outpoint key the recommendation uses (`outpointKey`). This is the core's
   * number, not the orchestrator's grid: a picker binds to it so every surface
   * shows one figure, and `absorbedSubDustSats` tells a coin that over-pays
   * apart from one that cannot pay at all.
   */
  candidateFees: CandidateFeeRow[];
  /**
   * The two targets selection uses. A coin below `fundingRequirementSats`
   * cannot fund the mint; selection PREFERS one clearing
   * `fundingPreferredSats`, the change-headroom target. Both are 0 before a
   * measurable plan exists, which says "unknown" rather than implying a floor.
   */
  fundingRequirementSats: number;
  fundingPreferredSats: number;
  /**
   * The coin the mint WOULD actually spend, after the explicit pick has been
   * applied, and the verdict that goes with it. `fundingRecommendation` answers
   * "what would we choose"; these answer "what happens if you press the
   * button", which is the question a CTA is gated on.
   *
   * Without them a consumer has to re-derive the verdict from
   * `selectedUtxo` plus the recommendation, and a consumer computing its own
   * funding policy is what the asset-safety rule forbids: the next asset class
   * added to the scanner would never reach it.
   */
  /**
   * Carries the coin's scan bucket and the assets the scan named on it
   * (`assets`): what an `asset-notice` must show, read off the coin that will
   * be spent, never off `fundingRecommendation.recommended`.
   */
  resolvedFundingUtxo: (CoreFundingUtxo & AnnotatedFundingUtxo) | null;
  resolvedFundingStatus: MintStatus | null;
  /**
   * What to tell the person when nothing covers: the case, the amount to
   * send and where (`insufficientFunds`). Set exactly when `resolvedFundingStatus` is
   * `insufficient` and the wallet's address is known; an agent reads the same.
   */
  insufficientFunds: InsufficientFunds | null;
  /**
   * The new cat goes onto the funding coin's first sat; what already sits
   * there is stated here, to be confirmed before the click: one checkbox per
   * request, unticked at first, labelled with `statements` word for word.
   * While unconfirmed the preview refuses (`resolvedFundingStatus: null`).
   * Empty when nothing sits there.
   */
  assetConsentRequests: AssetConsentRequest[];
  /** True when every request in `assetConsentRequests` is confirmed by `setAssetConsents`. The CTA needs it true. */
  assetConsentGiven: boolean;
  /**
   * The funding coin refused for what sits on the sat the new cat goes onto
   * (`funding-sat-unconfirmed`), with its sentence for the page; null
   * otherwise. With requests the checkboxes lift it, without (an asset with
   * no position, a cat on that sat) another coin has to be chosen; the
   * recommendation and the rows stay for that.
   */
  actionInputRefusal: ActionInputRefusal | null;
  /**
   * The new cat lands on the sat of an inscription that stays the wallet's
   * own: shown as information, never in the warning style and never a gate.
   * Empty otherwise.
   */
  landingInfo: string[];
  /** The lines of `landingInfo` with the assets behind every count (`LandingInfoFields.landingInfoDetails`). */
  landingInfoDetails: ToldSentence[];
  /**
   * What `resolvedFundingUtxo`'s fee pays over the rate, from `simulateMint`:
   * the same figure as that coin's row in `candidateFees`. `null` while no coin
   * resolves.
   */
  resolvedAbsorbedSubDustSats: number | null;
  /**
   * Set when the coin the user PICKED is not the coin that will be spent,
   * with the reason: `gone` (no longer among the candidates) or
   * `below-requirement` (still there, no longer covers at this rate).
   *
   * Cleared the moment the selection changes, and by `setWallet` and `reset`.
   *
   * `selectedUtxo` records what was asked for and is cleared only by
   * `setWallet` and `reset`, so without this a consumer renders the resolved
   * coin, is correct about the spend, and silently moves the user onto a
   * different coin than the one they chose.
   */
  droppedSelection: DroppedSelection | null;
  successTxId: string | null;
  /**
   * Why the last signed mint could not be put into the history, null when it
   * was. Set before the mint is sent, so it also stands when sending fails.
   * The mint is sent regardless. The text is for a log, not for the page.
   */
  historyError: string | null;
  /**
   * The price while no wallet is connected, at the snapshot's fee rate:
   * `estimateMintBeforeConnect`, the shared pre-connect wallet. `null` once a
   * wallet is set (the coin rows carry the exact price) and without a fee rate.
   */
  preConnectEstimate: MintBeforeConnectEstimate | null;
}

const EMPTY_RECOMMENDATION = emptyRecommendation<TxnOutput & AnnotatedFundingUtxo>();
const INSUFFICIENT_RECOMMENDATION = insufficientRecommendation<TxnOutput & AnnotatedFundingUtxo>();

export class Cat21MintOrchestrator {
  /* jscpd:ignore-start -- per-operation orchestrator state and operational body, deliberately
     mirrored across the mint / transfer / bid / inscribe orchestrators: the same shape of
     held state plus setters, setWallet / loadUtxos, recompute and the operation method, each
     driving its own per-operation snapshot and core flow (whose fee math and return shape
     differ). Per the typed-triple rule these are parallel public surfaces, not a shared base.
     The reactive plumbing they shared is in orchestrator-support; what stays is marked. */
  private wallet: MintWalletContext | null = null;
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
  private readonly store = new SnapshotStore<MintSnapshot>({
    state: 'idle',
    requestLeftOpen: null,
    isSigned: false,
    feeRate: null,
    selectedUtxo: null,
    fundingRecommendation: EMPTY_RECOMMENDATION,
    recommendedUsable: true,
    simulations: [],
    candidateFees: [],
    fundingRequirementSats: 0,
    fundingPreferredSats: 0,
    resolvedFundingUtxo: null,
    resolvedAbsorbedSubDustSats: null,
    previewUpToDate: false,
    resolvedFundingStatus: 'scanning', insufficientFunds: null,
    assetConsentRequests: [],
    assetConsentGiven: true,
    ...landingInfoFields([]), actionInputRefusal: null,
    droppedSelection: null,
    errorMessage: null,
    userMessage: null,
    userMessageCounts: [],
    failureCode: null,
    canRetryAsIs: false,
    successTxId: null,
    historyError: null,
    preConnectEstimate: null,
  }, (hasAudience) => this.watch.setAudience(hasAudience));
  /** Current snapshot; writes go only through `patch`. */
  private get snap(): MintSnapshot {
    return this.store.snapshot;
  }

  constructor(private readonly deps: MintOrchestratorDeps) {
    this.send = new OneSend(deps.openSends, { action: 'mint', network: deps.network });
    this.coins = new PaymentCoins({
      getUtxos: (address) => deps.getUtxos(address),
      txStatus: (txid) => deps.txStatus(txid),
      adoptKept: async () => { await Promise.all([adoptKeptSpends(deps.history, deps.network), deps.openSends.adopt(deps.history, deps.network, coinReaderOf(deps))]); },
    });
    this.watch = new OwnSpendWatch({ network: deps.network, txStatus: (txid) => deps.txStatus(txid), doubted: () => this.coins.doubted, reload: () => this.reloadCoins() });
  }

  /** Synchronous snapshot read. */
  getSnapshot(): MintSnapshot {
    return this.store.snapshot;
  }

  /**
   * Subscribe to snapshot changes. Fires immediately with the current
   * snapshot, then on every change. Returns an unsubscribe fn. A consumer
   * binds this to its reactivity in one line.
   */
  subscribe(listener: (s: MintSnapshot) => void): () => void {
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
   * The set is otherwise read ONCE, when the wallet connects. So a page that
   * connected while the funding transaction was still unconfirmed, or before
   * electrs had indexed it, holds an empty or stale set for as long as it
   * stays open: the CTA sits disabled, and no fee-rate change fixes it,
   * because the fee rate is not what is missing. Only a reload was.
   *
   * Deliberately NOT polled here. How often to re-read, and on what event, is
   * the consumer's call: a page that knows it just funded an address can ask
   * immediately, and one that does not should not be made to poll electrs on a
   * timer by a decision taken in this layer.
   *
   * Leaves the fee rate and any expert-mode selection alone, since neither is
   * invalidated by new coins arriving.
   */
  async refreshUtxos(): Promise<void> {
    if (!this.wallet) return;
    await this.loadUtxos(this.wallet);
  }

  /**
   * Set (or clear) the connected wallet. On a genuine wallet change, resets
   * form state, fetches the new wallet's UTXOs, and recomputes.
   *
   * Connect, switch or disconnect the wallet.
   *
   * A RE-EMISSION OF THE SAME WALLET IS A NO-OP. `WalletService`'s subject
   * pushes the same wallet again on every `onAccountChange`, and Xverse and
   * cat21-wallet fire that repeatedly, so a consumer binding that stream
   * straight to this method would otherwise re-run the whole load for a wallet
   * that did not change. That drops the orchestrator back through
   * `loading-utxos`, which tears any control gated on that state out of the DOM
   * for a frame; a click landing in that frame is lost, and the symptom is an
   * approval popup that never appears.
   *
   * Identity is the FULL tuple, not one address: comparing a single field
   * treats a real wallet change as a re-emission and keeps state belonging to
   * the previous wallet.
   *
   * To re-read the UTXO set for the wallet already connected, call
   * `refreshUtxos()`. This method deliberately no longer doubles as that.
   *
   * The fee rate is kept: it is a network property, and a consumer that set
   * it before the connect would otherwise hold a funded wallet with no verdict.
   */
  async setWallet(wallet: MintWalletContext | null): Promise<void> {
    if (sameWallet(this.wallet, wallet)) return;
    this.wallet = wallet;
    this.recomputeSeq++; // invalidate any in-flight recompute from the old wallet
    const keepsFailure = !wallet && failureOutlivesWallet(this.snap);
    if (!keepsFailure) this.exit.clear();
    const failure: TxFailurePatch = keepsFailure ? {} : NO_TX_FAILURE;
    this.patch({ previewUpToDate: false, assetConsentRequests: [], assetConsentGiven: true });
    this.patch({ selectedUtxo: null, droppedSelection: null, ...failure, successTxId: null });
    if (!wallet) {
      this.coins.clear();
      this.patch({
        simulations: [], fundingRecommendation: EMPTY_RECOMMENDATION, candidateFees: [], fundingRequirementSats: 0, fundingPreferredSats: 0,
        resolvedFundingUtxo: null, resolvedAbsorbedSubDustSats: null, resolvedFundingStatus: 'scanning', assetConsentRequests: [], assetConsentGiven: true, ...landingInfoFields([]), actionInputRefusal: null,
        ...(keepsFailure ? {} : { state: 'idle' as const }),
      });
      // Back to the pre-connect price.
      await this.recompute();
      return;
    }
    this.patch({ preConnectEstimate: null });
    await this.loadUtxos(wallet);
  }

  private async loadUtxos(wallet: MintWalletContext): Promise<void> {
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

  /**
   * The person's confirmations of `assetConsentRequests`: one per ticked
   * checkbox. Empty withdraws them; a changed request needs a new one.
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

  /**
   * Take an explicit funding pick, then RE-DECIDE.
   *
   * The pick feeds `selectedFundingUtxo` in the core, so the recommendation is
   * a different answer once it is set. Patching without recomputing leaves
   * `fundingRecommendation.status` describing the AUTO pick, which forces a
   * consumer to override the verdict locally in order to enable its CTA, and a
   * consumer that computes its own funding policy is exactly what the
   * asset-safety rule forbids: the next asset class added to the scanner would
   * never reach it.
   */
  setSelectedUtxo(utxo: (TxnOutput & FundingPinContent) | null): void {
    if (sameSelection(this.snap.selectedUtxo, utxo)) return;
    // A drop describes the PREVIOUS pick; the recompute decides the new one.
    this.patch({ selectedUtxo: withShownContent(utxo, this.snap.fundingRecommendation), droppedSelection: null });
    this.inputChanged();
    void this.recompute();
  }

  /**
   * Execute the mint: pick via `resolveFundingPick` (the explicit override
   * while it still covers, else the recommended coin on `auto` and on
   * `asset-notice`, never an asset coin on `expert-required` unless the user
   * chose it), the fee the preview row shows for that coin, build, and
   * sign+broadcast via the wallet's internal signer. Browser wallets sign-and-broadcast in one call;
   * watch-only wallets bridge through `promptForSignedPsbt`.
   *
   * Do not call a setter between the user's click and this call; gate the
   * action on `previewUpToDate` instead. A setter there starts a new
   * recompute, and the call is refused as `FundingPreviewStaleError`.
   */
  async mint(
    promptForSignedPsbt?: (unsigned: { base64: string; hex: string }) => Promise<string>,
  ): Promise<{ txId: string }> {
    refuseStalePreview(this.settledSeq, this.recomputeSeq, this.snap.selectedUtxo, (failure) => this.patch({ ...failure }), this.changedThisTick);
    this.previewReads.clicked();
    // What this click finds out is shown only while the form is the one it was started from.
    const seq = this.recomputeSeq;
    const wallet = this.wallet;
    const feeRate = this.snap.feeRate;
    const rec = this.snap.fundingRecommendation;
    // The same resolution the core and the snapshot's `resolvedFundingUtxo`
    // use, so the coin spent is the coin the enabled CTA promised. On
    // `asset-notice` that is the recommended asset coin, spent after the notice.
    const selected: TxnOutput | null = resolveFundingPick(
      rec,
      this.snap.fundingRequirementSats,
      this.snap.selectedUtxo,
    );
    assertPinnedFundingResolved(this.snap.selectedUtxo, selected, rec, this.snap.fundingRequirementSats);
    await assertPinnedContentFresh(this.snap.selectedUtxo, this.deps.scan, rec, () => void this.recompute());

    if (!wallet) throw new Error('No wallet connected');
    if (!feeRate) throw new Error('No fee rate set');
    if (!selected) {
      throw unfundedError(this.snap.resolvedFundingStatus, rec, 'No UTXO selected', this.previewError);
    }

    const paymentPublicKey = hex.decode(wallet.paymentPublicKey);
    // The fee the picker showed for this coin, from the same measurement that
    // decided it covers (mint.core's build), so what is signed is what was
    // shown. The preview belongs to the current inputs (refuseStalePreview),
    // and every coin is a candidate, so a coin that covers has a priced row.
    const row = this.snap.candidateFees.find((f) => f.txid === selected.txid && f.vout === selected.vout);
    if (!row || row.finalFeeSats === null) {
      throw new Error(`the preview has no fee for ${selected.txid}:${selected.vout}, which it picked`);
    }
    const transactionFee = BigInt(row.finalFeeSats);

    const { prompt: ask, failure, exported } = handOut(promptForSignedPsbt);
    let isWalletAsked = false;
    this.send.begin();
    this.exit.clear();
    this.patch({ state: 'minting', ...NO_TX_FAILURE, successTxId: null, historyError: null });
    try {
      const { txId } = await this.signature.run(wallet, async (beforeSending) => {
        const { tx } = createTransaction(
          wallet.type,
          wallet.ordinalsAddress,
          selected,
          paymentPublicKey,
          wallet.paymentAddress,
          transactionFee,
          false,
          this.deps.network,
        );
        // Read the funding coin again and check the transaction to be signed:
        // what sits on the sat the new cat goes onto must be confirmed as it is now.
        await consentedMint(this.mintParams(wallet, paymentPublicKey, feeRate), selected, tx.toPSBT(0), this.deps.catUtxoContent);
        assertPickUnspent(selected, rec);
        const signer = findSignerOrThrow(wallet.type);
        isWalletAsked = true;
        return firstValueFrom(
          signer.signSingleFundingInput({
            psbtBytes: tx.toPSBT(0),
            paymentAddress: wallet.paymentAddress,
            paymentPublicKey: wallet.paymentPublicKey,
            network: this.deps.network,
            broadcast: (txHex: string) => {
              beforeSending();
              this.patch({}); // `isSigned`
              this.send.sending(txHex);
              const mint = { hex: txHex, recipient: wallet.ordinalsAddress, payer: wallet.paymentAddress, sentBefore: signsOutsideTheBrowser(wallet.type) };
              return from(sendCatMint(mint, this.deps.history.storage, (h) => sendUnlessOut(h, 'mint', { send: (x) => this.deps.broadcast(x), txStatus: (id) => this.deps.txStatus(id) }), (historyError) => this.patch({ historyError })));
            },
            promptForSignedPsbt: ask && ((unsigned) => from(ask(unsigned))),
          }),
        );
      });
      this.send.succeeded(txId, wallet.paymentAddress, { isShown: this.snap.historyError !== null && !sameWallet(this.wallet, wallet) });
      this.patch({ state: 'success', successTxId: txId });
      return { txId };
    } catch (err) {
      if (!isWalletAsked && this.reportRefusedCoin(err, seq)) throw err;
      const failed = executeFailure(err, failure);
      this.send.failed(err, failed, wallet.paymentAddress, exported());
      const nothingSent = exported() === null && !failureOutlivesWallet(failed);
      this.patch({ state: 'error', ...failed, canRetryAsIs: retryAsIs({ failureCode: failed.failureCode, nothingSent }) });
      this.exit.attemptFailed({ mayBeOut: failureOutlivesWallet(this.snap), coinGone: this.snap.failureCode === 'outpoint-spent' });
      // Another form of the page may have spent a coin of this list meanwhile.
      if (this.coins.isOutdated) void this.recompute();
      throw err;
    }
  }

  /**
   * A click refused for what the funding coin carries now looks like a preview
   * refused for it: the sentence, the current list, no checkbox ticked. The
   * wallet was not asked, so nothing sends the person there. Any other error
   * is left to the caller, a coin already spent too: that one needs new coins.
   */
  private reportRefusedCoin(err: unknown, seq: number): boolean {
    if (!(err instanceof InscribeInputError) || err.code === 'outpoint-spent') return false;
    const refusal = actionInputRefusalOf(err);
    if (refusal === null) return false;
    if (seq !== this.recomputeSeq) {
      this.showCurrentForm();
      return true;
    }
    this.patch({
      state: 'ready', ...NO_TX_FAILURE,
      actionInputRefusal: refusal, assetConsentRequests: consentRequestsOf(err), assetConsentGiven: false, ...landingInfoOf(err),
      resolvedFundingStatus: null, insufficientFunds: null,
    });
    this.consents.refused();
    if (this.coins.isOutdated) void this.recompute();
    return true;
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
   * "Mint another": wipes the form and keeps the wallet. It leaves `feeRate` null: call `setFeeRate` again,
   * until then nothing is priced and the funding status stays `scanning`.
   */
  reset(): void {
    // After a transaction this page knows its coins no better than the server
    // does. After an unclear answer the list stays as it is: a second try then
    // as a rule spends the same coin, so at most one of the two goes through.
    const reread = this.snap.state === 'success' || this.coins.isOutdated ? this.wallet : null;
    this.exit.clear();
    this.patch({
      feeRate: null,
      selectedUtxo: null,
      simulations: [],
      fundingRecommendation: EMPTY_RECOMMENDATION,
      candidateFees: [],
      fundingRequirementSats: 0,
      fundingPreferredSats: 0,
      resolvedFundingUtxo: null,
      resolvedAbsorbedSubDustSats: null,
      resolvedFundingStatus: 'scanning',
      assetConsentRequests: [],
      assetConsentGiven: true,
      ...landingInfoFields([]), actionInputRefusal: null,
      droppedSelection: null,
      ...NO_TX_FAILURE,
      successTxId: null,
      historyError: null,
      preConnectEstimate: null,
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
    if (!wallet || !feeRate || (this.utxos.length === 0 && !this.utxosRead)) {
      // Read-and-empty is a verdict; missing wallet or fee rate is no verdict.
      const measuredEmpty = this.utxosRead && this.utxos.length === 0;
      this.patch({
        simulations: [], candidateFees: [], fundingRequirementSats: 0, fundingPreferredSats: 0,
        fundingRecommendation: measuredEmpty ? INSUFFICIENT_RECOMMENDATION : EMPTY_RECOMMENDATION,
        resolvedFundingUtxo: null,
        resolvedAbsorbedSubDustSats: null,
        resolvedFundingStatus: measuredEmpty ? 'insufficient' : 'scanning',
        // The price is not known yet, so the sentence names no amount.
        insufficientFunds: measuredEmpty && wallet ? insufficientFunds({ action: 'mint', candidates: [], requiredSats: null, paymentAddress: wallet.paymentAddress }) : null,
        assetConsentRequests: [], assetConsentGiven: true, ...landingInfoFields([]), actionInputRefusal: null,
        droppedSelection: null,
        preConnectEstimate: !wallet && feeRate ? estimateMintBeforeConnect({ feeRatePerVbyte: feeRate, network: this.deps.network }) : null,
        ...this.settle(seq),
      });
      return;
    }
    // The snapshot answer is now stale. `state` stays 'ready' through this
    // window, so it is the wrong thing to gate a CTA on.
    if (this.snap.resolvedFundingStatus !== 'scanning') {
      this.patch({ resolvedFundingStatus: 'scanning' });
    }
    const paymentPublicKey = hex.decode(wallet.paymentPublicKey);
    // Safe-auto recommendation: delegate to mint.core's `simulateMint` (the
    // guess-free target + content-scan selection, single source of truth), then
    // lift its CoreFundingUtxo picks back into the TxnOutput domain by outpoint.
    let fundingRecommendation: FundingRecommendation<TxnOutput & AnnotatedFundingUtxo> = EMPTY_RECOMMENDATION;
    let candidateFees: CandidateFeeRow[] = [];
    let recomputeError: string | null = null;
    let fundingRequirementSats = 0;
    let fundingPreferredSats = 0;
    let resolvedFundingUtxo: (CoreFundingUtxo & AnnotatedFundingUtxo) | null = null;
    let resolvedAbsorbedSubDustSats: number | null = null;
    let resolvedFundingStatus: MintStatus | null = null;
    let droppedSelection: DroppedSelection | null = null;
    let shortfall: InsufficientFunds | null = null;
    let assetConsentRequests: AssetConsentRequest[] = [];
    let landing = landingInfoFields([]);
    let consentRefusal: InscribeInputError | null = null;
    try {
      // A refusal of the funding coin's first sat comes back beside the
      // priced coins: the rows and the recommendation stay, so the page can
      // offer another coin while it shows the refusal and its checkboxes.
      const { simulation: mintSim, refusal } = await previewMint(this.mintParams(wallet, paymentPublicKey, feeRate), {
        utxos: this.utxosPort(),
        scan: scanWhile(reads.scan, () => seq === this.recomputeSeq),
        catUtxoContent: reads.catUtxoContent,
      });
      consentRefusal = refusal;
      assetConsentRequests = mintSim.assetConsentRequests;
      landing = landingInfoFields(mintSim.landingInfoDetails);
      fundingRecommendation = liftRecommendationByOutpoint(mintSim.recommendation, this.utxos);
      candidateFees = mintSim.candidateFees;
      fundingRequirementSats = mintSim.fundingRequirementSats;
      fundingPreferredSats = mintSim.fundingPreferredSats;
      resolvedFundingUtxo = mintSim.fundingUtxo;
      resolvedAbsorbedSubDustSats = mintSim.absorbedSubDustSats;
      resolvedFundingStatus = mintSim.status;
      shortfall = mintSim.insufficientFunds;
      droppedSelection = mintSim.droppedSelection;
    } catch (err) {
      fundingRecommendation = EMPTY_RECOMMENDATION;
      // Keep the REASON. An empty recommendation renders as a disabled control,
      // so discarding the error here produces a screen that refuses and cannot
      // say why, which is indistinguishable from an empty wallet and takes a CI
      // bisect to tell apart.
      if (seq === this.recomputeSeq) this.previewError = err;
      recomputeError = `Could not price the funding coins: ${errorMessage(err)}`;
    }
    if (seq !== this.recomputeSeq) return; // a newer input superseded this run
    this.patch({
      assetConsentRequests,
      assetConsentGiven: consentRefusal === null,
      ...landing,
      // The refusal with its own sentence ("… Confirm it below to use this
      // coin."), shown neutrally above the checkboxes; never the pricing
      // failure's reload sentence.
      actionInputRefusal: consentRefusal ? actionInputRefusalOf(consentRefusal) : null,
      // A failed recompute yields NO rows rather than rows claiming every coin
      // cannot fund the mint. That claim would be false: the reason is in
      // `errorMessage`, not the fee rate, and a picker rendering "can't fund at
      // this rate" against a whole wallet states something nobody measured.
      simulations: recomputeError ? [] : this.rowsFrom(candidateFees),
      fundingRecommendation, candidateFees,
      fundingRequirementSats, fundingPreferredSats,
      resolvedFundingUtxo, resolvedAbsorbedSubDustSats, resolvedFundingStatus, insufficientFunds: shortfall, droppedSelection,
      ...this.settle(seq),
      // Keeping the reason is not enough on its own: every consumer gates its
      // banner on `state === 'error'`, so a message written while the state
      // stays `ready` is unreachable and the screen falls through to "not
      // enough Bitcoin, add funds" for what is a code or network fault.
      // What a failed attempt or an unread coin list wrote stays: a preview
      // that works says nothing about either (`ErrorExit`).
      ...(recomputeError
        ? this.exit.previewFailed({ ...previewFailure(recomputeError), state: 'error' as const })
        : this.snap.state === 'error' ? this.exit.previewWorked() : NO_TX_FAILURE),
      ...(consentRefusal ? { resolvedFundingStatus: null, insufficientFunds: null } : {}),
    });
  }

  /**
   * Guess-free realised fee for one funding coin, or null when it can't mint at
   * the fee rate. Measures the with-change form and falls back to no-change /
   * absorb, so a coin that genuinely fits is never rejected.
   */
  /**
   * The picker's per-coin grid, DERIVED from the core's per-candidate fees
   * rather than priced a second time.
   *
   * Every field follows from the fee the core already measured. The cat output
   * is the mint's fixed postage; change is what is left after postage and the
   * realised fee, which lands at exactly 0 for a coin whose leftover was folded
   * in, because that fee already absorbed it. So there is nothing here a second
   * round of PSBT builds could learn.
   *
   * Pricing every coin twice cost ~1.8 ms per coin per pass, and the two passes
   * disagreed about the tip: this one never subtracted it while the core always
   * did, so the day a tip was wired through, every row would have shown a fee
   * and a change the mint would not produce. One source cannot drift from
   * itself.
   */
  private rowsFrom(candidateFees: CandidateFeeRow[]): UtxoSimulationRow[] {
    const feeByOutpoint = new Map(candidateFees.map((f) => [outpointKey(f), f] as const));
    return this.utxos.map<UtxoSimulationRow>((utxo) => {
      const fee = feeByOutpoint.get(outpointKey(utxo));
      if (!fee || fee.finalFeeSats === null || fee.vsize === null) {
        return { utxo, simulation: null, insufficient: true };
      }
      return {
        utxo,
        simulation: {
          vsize: fee.vsize,
          finalTransactionFee: BigInt(fee.finalFeeSats),
          amountToRecipient: BigInt(CAT21_POSTAGE_SATS),
          singleInputAmount: BigInt(utxo.value),
          changeAmount: BigInt(utxo.value - CAT21_POSTAGE_SATS - fee.finalFeeSats),
        },
        insufficient: false,
      };
    });
  }

  private mintParams(wallet: MintWalletContext, paymentPublicKey: Uint8Array, feeRate: number): MintCoreParams {
    return {
      walletType: wallet.type,
      network: this.deps.network,
      paymentPublicKey,
      paymentAddress: wallet.paymentAddress,
      recipientAddress: wallet.ordinalsAddress,
      feeRatePerVbyte: feeRate,
      selectedFundingUtxo: this.snap.selectedUtxo ? toCoreFundingPin(this.snap.selectedUtxo) : undefined,
      fundingTopology: resolveFundingTopology(this.deps.fundingTopology, wallet),
      assetConsents: this.consents.given,
      ownAddresses: [wallet.ordinalsAddress],
    };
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
  private patch(next: Omit<Partial<MintSnapshot>, keyof TxFailureSnapshotFields> & TxFailurePatch): void {
    // The history shows a mint it holds; one it could not keep would be forgotten here.
    if (next.successTxId === null) this.send.leave({ isListed: this.snap.historyError !== null });
    // Whether the recommendation may be shown as the best fit follows from it,
    // so it is derived with every write of it.
    if (next.assetConsentRequests) this.consents.asked(next.assetConsentRequests);
    if (next.fundingRecommendation) next = { ...next, recommendedUsable: recommendedUsable(next.fundingRecommendation) };
    this.store.patch(this.signature.hold(withInsufficientFunds(next, payerOf(this.wallet, this.deps.network, next.fundingRequirementSats ?? null))));
    this.watch.follow(this.snap);
  }
}

