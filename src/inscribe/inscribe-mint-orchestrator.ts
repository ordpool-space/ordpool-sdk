import { amountSentence, type SentencePart } from '../format/amount-sentence.js';
import { formatCount } from '../format/mempool-format.js';
import { insufficientFunds, payerOf, withInsufficientFunds, type InsufficientFunds } from '../cat21-fee/insufficient-funds.js';
import { firstSignedBy } from './sign-commit-and-reveal.js';
import { OpenSignature, type OpenSignatureFields } from '../cat21-core/open-signature.js';
import { landingInfoFields, type LandingInfoFields, type SentenceCount, type ToldSentence } from '../cat21-core/asset-names.js';
import { firstValueFrom, from } from 'rxjs';
import { hex } from '@scure/base';

import { classificationVerdict, ContentScanPort } from '../cat21-core/ports.js';
import { IndexPorts, PreviewReads } from '../cat21-core/preview-reads.js';
import { DroppedSelection, describeFundingPick, FundingPinContent, pickedFundingStatus, readOncePerOutpoint, recommendAvoidingConfirmation, recommendedUsable, resolveFundingPick, selectFunding, unpickedFundingStatus, withoutActionInputs, type FundingStatus } from '../cat21-core/select-funding.js';
import { readingPickAhead } from '../cat21-core/silent-index.js';
import { changeDustFloor } from '../cat21-script/address-format.js';
import {
  AnnotatedFundingUtxo,
  emptyRecommendation,
  ExpertRequiredCause,
  FundingRecommendation,
  insufficientRecommendation,
  FundingTopologySetting,
  resolveFundingTopology,
  type LandingCovered,
} from '../cat21-fee/funding-safety.js';
import type { CandidateFeeRow } from '../cat21-fee/candidate-fees.js';
import { builderRefusal, candidateFeesOf } from './inscribe-candidate-fees.js';
import { assertPinnedFundingResolved, isFundingSelectionChangedError } from '../cat21-fee/funding-selection-changed-error.js';
import { sameWallet } from '../wallet/wallet-identity.js';
import { Network } from '../network.js';
import { TxnOutput } from '../cat21-mint/cat21.service.types.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import {
  compressLikeOrd,
  type InscriptionContentEncoding,
  type OrdCompressedBody,
} from './inscribe-compression.helper.js';
import { loadBrotliWasm, type BrotliWasmSource } from './brotli-wasm-encoder.js';
import type { InscribeSatSource } from './inscription-commit.helper.js';
import type { ChildRevealParent } from './inscription-child-reveal.helper.js';
import {
  createBatchChildInscribeTransactions,
  createBatchInscribeTransactions,
  simulateBatchInscribeFees,
  type BatchInscribeMode,
  type BatchParent,
  type CreateBatchInscribeTransactionsArgs,
} from './inscription-batch.helper.js';
import { OrdEnvelopeField } from './inscription-envelope.js';
import { SimulateInscribeFeesArgs, SimulateInscribeFeesResult, simulateInscribeFees } from './inscription-fee.helper.js';
import { assertRevealWithinStandardWeight, RevealWeightVerdict, revealWeightVerdict } from './inscription-reveal.helper.js';
import { RevealBreakdown } from './reveal-breakdown.js';
import { failureAfter } from '../cat21-broadcast/hand-out.js';
import { NO_TX_FAILURE, coinsUnavailableFailure, failureOutlivesWallet, outpointSpentFailure, previewFailure } from '../cat21-broadcast/tx-failure-message.js';
import type { InscriptionPropertiesInput } from './inscription-properties.js';
import { synthesizeEnvelopeFields, type CreateInscribeTransactionsArgs } from './inscription.service.helper.js';
import { prepareInscribeFundingInput } from './inscription-input-adapter.js';
import { preConnectWallet } from '../cat21-fee/pre-connect-funding.js';
import type { InscribeBeforeConnectEstimate } from './inscribe-pre-connect-estimate.js';
import type { InscribeBroadcastTransport, PackageAcceptResult } from './inscribe-package-broadcast.js';
import { isOwnSpend, OwnSpendWatch, PaymentCoins } from '../cat21-core/own-spends.js';
import { adoptKeptSpends } from '../history/kept-spends.js';
import { inscribeBatchContentId, inscribeContentId } from '../history/inscribe-content-id.js';
import { sentTx } from '../history/one-send.js';
import { REPEAT_INSCRIBE, type OpenSends } from '../history/open-sends.js';
import type { InscribeHistoryEntry } from '../history/wallet-history.js';
import { checkCoins } from '../cat21-core/slots.js';
import { assertPickUnspent, assertPinnedContentFresh, sameSelection, scanWhile, SnapshotStore, withShownContent } from '../cat21-core/orchestrator-support.js';
import {
  createInscribeTransactionsOf,
  InscribeAndBroadcastArgs,
  InscribeAndBroadcastResult,
  inscribeAndBroadcast,
  inscribeBatchAndBroadcast,
} from './inscribe-orchestrator.js';
import type { KeptPair } from './keep-pair.js';
import type { RevealRemaker } from './reveal-remaker.js';
import { WayBack, coinReaderOf } from './amount-back.js';
import type { SetAside } from './set-aside.js';

/**
 * High-level inscribe API. Plain class, no signals. Sibling of
 * `Cat21MintOrchestrator`: the SDK owns this orchestration; a consumer IMPORTS
 * it ready-made and binds its `subscribe(listener)` callback to whatever
 * reactivity it uses in ONE line. The orchestrator wires wallet-backed commit
 * signing internally (the signer registry, via `inscribeAndBroadcast`) and the
 * fee/selection logic (the shared `simulateInscribeFees` + the force-scanning
 * `selectFunding`); the consumer supplies only its I/O (electrs/ord/broadcast)
 * as `InscribeOrchestratorDeps` and the connected wallet via `setWallet`.
 *
 * # Two-tx model
 *
 * Every inscribe produces a commit + reveal pair. The simulation grid shows the
 * sum of both fees + the funding requirement. `mint()` calls
 * `inscribeAndBroadcast`, which collects the wallet's signature on the commit's
 * funding input, signs the reveal with the ephemeral key, and only then sends
 * both through the required `transport` as one validated package
 * (`testmempoolaccept`, then `submitpackage`). Nothing reaches the network
 * before every signature is in. The key of the commit output appears neither
 * in the snapshot nor in an error (see `inscribe-orchestrator.ts`).
 */

/**
 * The per-mint payload the consumer wires in via `setContent`. `body` +
 * `contentType` land in the inscription envelope; `tip` becomes the reveal's
 * vout[1]; the rest are optional ord envelope tags. `recipient` defaults to the
 * connected wallet's ordinals address when unset.
 */
import { InscribeInputError, failInscribe, inscribeSentNothing } from './inscribe-errors.js';
import { inscribeFailure, type InscribeFailureCode, type InscribeFailurePatch } from './inscribe-failure.js';
import { selectPaddingUtxo } from './padding-utxo.js';
import { batchParentFromInscriptionId } from './parent-resolve.js';
import { errorMessage } from '../wallet/wallet-error.js';
import { isRelayableFeeRate } from '../cat21-fee/min-relay-fee.js';
import { ErrorExit } from '../cat21-core/error-exit.js';
import { GivenConsents } from '../cat21-core/given-consents.js';
import { PreviewSnapshotFields, refuseStalePreview, sameInput } from '../cat21-core/orchestrator-support.js';
import { ActionInputExpectation, ActionInputRefusal, actionInputRefusalOf, assertNotOwnSpend, parentUncheckedError } from './action-input-check.js';
import { assertInscribeConsented, consentedLanding, consentRequestsOf, type ChosenRareSat, type ConsentedLanding, inscribeConsentContext, inscribeFlowOf, inscribeLandingCovered, landingInfoOf, landingRefusalOf, nothingLands, readActionInputs, readFundingLanding, type ActionInputsRead, type InscribeConsentContext, type InscribeFlow, type InscribeLeaving } from './inscribe-asset-consent.js';
import { type AssetConsent, type AssetConsentRequest } from '../cat21-core/asset-consent.js';
import type { CatUtxoContentPort } from '../cat21-core/cat-utxo-content.js';
import { unfundedError } from '../cat21-core/coin-details.js';
import { awaitsClick, retryAsIs, type RetrySnapshotFields } from '../cat21-core/awaits-click.js';

/**
 * What is being inscribed: a file, or a delegate that points at another
 * inscription's content (ord's `--delegate` with no `--file`). One or the
 * other, so a screen can ask the question once and hide what does not apply.
 */
export type InscribeSource =
  | { kind: 'file'; body: Uint8Array; contentType?: string }
  | { kind: 'delegate'; delegate: string };

/**
 * The sat to inscribe onto, ord's `--satpoint` / `--sat`: either a sat inside
 * the funding coin, or a sat in another taproot coin (a rare sat at the
 * ordinals address). Omitted, the inscription lands on the funding coin's
 * first sat, which is what an ordinary inscribe does.
 *
 * Either kind may need `paddingUtxo` when the sat sits less than a dust limit
 * into its coin; the error then says how many sats that coin needs.
 */
export type InscribeSatTarget =
  | { kind: 'in-funding'; offset: number }
  | { kind: 'in-utxo'; utxo: InscribeSatSource; offset: number };

export interface InscribeContent {
  /** File or delegate. */
  source: InscribeSource;
  envelopeFields?: ReadonlyArray<OrdEnvelopeField>;
  /** Optional reveal vout[1] tip. */
  tip?: { address: string; value: number };
  note?: string;
  contentEncoding?: InscriptionContentEncoding;
  /** Pointer (tag 0x02) sat offset; must be < 546. */
  pointer?: number;
  /** CBOR metadata (tag 0x05), pre-encoded; chunked over 520. */
  metadata?: Uint8Array;
  /** Metaprotocol identifier (tag 0x07), UTF-8. */
  metaprotocol?: string;
  /** Rune-name commitment (tag 0x0d) as the rune's u128 value. */
  rune?: bigint;
  /** CBOR properties (tag 0x11), pre-encoded; chunked over 520. */
  properties?: Uint8Array;
  /** Properties-encoding hint (tag 0x13); only alongside properties. */
  propertyEncoding?: 'br';
  /**
   * Tag push-encoding choice. `false` (default) = data push (ord-standard,
   * charm-free); `true` = pushnum for tags 1–16 (1 byte smaller, ord's
   * `vindicated` charm). Threads to both the fee preview and the mint.
   */
  minimalTagPush?: boolean;
  /** Override for the inscription's recipient. Defaults to wallet.ordinalsAddress. */
  recipient?: string;
  /** The inscription's title, ord's `--title`. */
  title?: string;
  /** Traits in order, a batchfile's `traits:`. */
  traits?: InscriptionPropertiesInput['traits'];
  /** Inscriptions this one is a gallery of, ord's `--gallery`. */
  gallery?: InscriptionPropertiesInput['gallery'];
  /** Compress title/traits/gallery as `--compress` does. Needs `deps.brotliWasm`. */
  compressProperties?: boolean;
  /**
   * Compress the body as ord's `--compress` does: brotli, kept only when the
   * result is strictly smaller. The orchestrator compresses during recompute,
   * prices the compressed body in the preview and sets `contentEncoding`
   * itself; `snapshot.compression` carries what it saved. Needs
   * `deps.brotliWasm`. A file source only.
   */
  compressBody?: boolean;
  /** The inscription output's value, ord's `--postage`. Default 546. */
  postageSats?: number;
  /**
   * The sat to inscribe onto. With `kind: 'in-funding'` the coin holding it
   * must be chosen via `setSelectedUtxo`; the automatic pick would use
   * another coin, and so another sat.
   */
  satTarget?: InscribeSatTarget;
  /** A second payment UTXO, when the chosen sat needs padding (see `InscribeSatTarget`). */
  paddingUtxo?: TxnOutput;
  /** The commit's own fee rate, ord's `--commit-fee-rate`. Default: the fee rate. */
  commitFeeRatePerVbyte?: number;
}

/**
 * One row in the per-UTXO simulation grid (the expert picker).
 * `insufficient: true` — the UTXO can't cover `fundingRequirementSats` at the
 * current rate; `false` — viable, `simulation` carries the commit + reveal
 * vsize / fee breakdown.
 */
export interface InscribeUtxoSimulation {
  utxo: TxnOutput;
  simulation: SimulateInscribeFeesResult | null;
  insufficient: boolean;
  /** What this coin would cost and produce; `null` when it cannot fund the inscription. */
  preview: InscribePreview | null;
  /** Why the builder refused this coin, worded for the person; absent when it was simply priced. */
  unavailableReason?: string;
  /** The same sentence for `sentenceWithFiat`; absent when the builder did not word it. */
  unavailableReasonParts?: SentencePart[];
}

/**
 * One computed result per funding coin, everything a screen shows about the
 * cost, taken from the same planning the build runs.
 */
export interface InscribePreview {
  commitVsize: number;
  commitFeeSats: number;
  revealVsize: number;
  /** The reveal's weight in weight units, the number checked against `MAX_STANDARD_TX_WEIGHT`. */
  revealWeight: number;
  revealFeeSats: number;
  /** Commit plus reveal miner fees. */
  totalFeeSats: number;
  /** Sats the inscription itself carries. */
  postageSats: number;
  /** What the funding coin must hold: the commit output plus the commit fee. */
  fundingRequirementSats: number;
  /** Fees plus postage plus any tip: what leaves the wallet. */
  totalSpentSats: number;
  /** How often the wallet asks to sign for this shape. */
  walletPrompts: number;
  /**
   * The change that comes back to the payment address, or `null` when the
   * leftover is below that address's dust floor and goes to the miners.
   */
  changeSats: number | null;
  /** What the commit pays over the rate for want of a change output, the same figure as this coin's row in `candidateFees`; 0 when it pays the rate. */
  absorbedSubDustSats: number;
  /** The tip output, or `null` when there is none. */
  tipSats: number | null;
  /** What each part of each inscription costs in the reveal, in bytes, weight, vbytes and sats. */
  revealBreakdown: RevealBreakdown;
}

/**
 * What the wallet is being asked to sign right now, emitted before each
 * prompt so a screen can say which signature is coming.
 */
export interface InscribeSigningStep {
  step: number;
  of: number;
  what: 'commit' | 'parent-inputs' | 'satpoint-inputs' | 'parent-and-satpoint-inputs';
}

/**
 * What `compressBody` saved, ord's `--compress` rule applied: the compressed
 * body is inscribed only when it is strictly smaller than the original.
 * `contentEncoding: null` means compressing did not help and the original
 * bytes are what gets inscribed, so a screen can say so instead of showing a
 * saving of zero.
 */
export interface InscribeCompression {
  /** Bytes before compressing. */
  originalSize: number;
  /** Bytes being inscribed; equals `originalSize` when compressing did not help. */
  compressedSize: number;
  /** `originalSize - compressedSize`; 0 when compressing did not help. */
  savedBytes: number;
  /** The `content_encoding` being written, or `null` when the original is inscribed. */
  contentEncoding: 'br' | null;
}

/**
 * The second coin spent to pad a chosen sat's alignment output. A sat sitting
 * less than a dust limit into its coin leaves the sats before it as an output
 * too small to relay; this coin covers the difference, and every sat of it
 * returns in that output.
 */
export interface InscribePadding {
  /** The coin being spent as padding. */
  utxo: TxnOutput;
  /** Sats the padding output was short of its dust floor. */
  shortfallSats: number;
  /** `true` when the orchestrator sourced the coin, `false` when `paddingUtxo` was set. */
  automatic: boolean;
}

/** A parent the orchestrator located, as a screen shows it. */
export interface InscribeResolvedParent {
  id: string;
  /** The address it sits at, and returns to. */
  address: string;
  /** Sats in the coin holding it; it returns with exactly this value. */
  value: number;
  /** `<txid>:<vout>` of the coin the reveal spends and hands back. */
  outpoint: string;
}

/** State machine the consumer's template branches on. Sibling of the cat21 mint. */
export type InscribeMintState =
  | 'idle' | 'loading-utxos' | 'ready' | 'minting' | 'success' | 'error';

/** The connected wallet's addresses + type; the consumer supplies it. */
export interface InscribeWalletContext {
  type: KnownOrdinalWalletType;
  ordinalsAddress: string;
  paymentAddress: string;
  /** hex-encoded payment public key. */
  paymentPublicKey: string;
  /**
   * hex-encoded ordinals public key, x-only or compressed. Needed to spend
   * anything sitting at the ordinals address, which today means a batch naming
   * its parents by id (`parentIds`).
   */
  ordinalsPublicKey?: string;
}

/** I/O the orchestrator delegates to the consumer's infra — all plain async. */
export interface InscribeOrchestratorDeps {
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
   * Where each inscription and cat sits on a coin the inscription spends for
   * its own sake (the chosen sat's coin, a satpoint, the padding coin), so
   * what would leave with it is named with where it goes
   * (`readActionInputs`). `UtxoContentScanner` implements it.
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
   * Where the signed commit and reveal go, validated and sent as one package.
   * Usually `esploraInscribeTransport([<your electrs /api base>], { history })`.
   */
  transport: InscribeBroadcastTransport;
  network: Network;
  /**
   * The hosted `wasm/brotli_wasm_bg.wasm` (URL) or its bytes. Needed for
   * `compressProperties`, which compresses inside the synchronous builder.
   */
  brotliWasm?: BrotliWasmSource;
  /**
   * Base URL of an ord server with the JSON API, e.g.
   * `https://ord.ordpool.space`. Needed to resolve a batch's `parentIds`.
   */
  ordBaseUrl?: string;
}

/** One click, for the page's list of open sends. */
interface InscribeAttempt {
  contentId: string;
  payer: string;
  commitHex: string | null;
  /** The entry kept when the commit was given to a wallet outside the browser. */
  exported: InscribeHistoryEntry | null;
  remaker: RevealRemaker | null;
  wayBack: WayBack | null;
  /** Stores the pair with its key when the browser could not before it went out. */
  keep: ((pair: KeptPair) => Promise<void>) | null;
  /** Until the wallet was asked, a refused coin leaves the form ready (`reportMintRefusal`). */
  isWalletAsked: boolean;
}

/** Everything a consumer template needs, emitted on every state change. */
/** Mirrors mint.core's three outcomes for the resolved funding answer. */
export type InscribeFundingStatus = FundingStatus;

export interface InscribeSnapshot extends PreviewSnapshotFields, RetrySnapshotFields, OpenSignatureFields {
  state: InscribeMintState;
  feeRate: number | null;
  /**
   * The pinned coin, with what was shown on it when it was chosen (`bucket`,
   * `assets`, filled from the recommendation when the caller passed a bare
   * coin). A later scan finding more on it drops the pin as `contents-changed`.
   */
  selectedUtxo: (TxnOutput & FundingPinContent) | null;
  content: InscribeContent | null;
  /** The batch being inscribed, when `setBatch` was used instead of `setContent`. */
  batch: InscribeBatchContent | null;
  simulations: InscribeUtxoSimulation[];
  /**
   * What each coin would cost, one row per entry of `simulations`, in the
   * shape the mint uses: `finalFeeSats` is commit plus reveal fee (folded
   * change included), `vsize` the two together, `absorbedSubDustSats` what the
   * commit pays beyond the rate for want of a change output. Derived from the same simulation that decides
   * whether the coin covers, so the card shows the fee that gets signed.
   */
  candidateFees: CandidateFeeRow[];
  fundingRecommendation: FundingRecommendation<TxnOutput & AnnotatedFundingUtxo>;
  /**
   * False when the recommended coin is refused outright by the landing check
   * (its `landingRefusal.kind` is 'hard'): it stays the recommendation for
   * want of another, but a page never shows it as the best fit. True otherwise.
   */
  recommendedUsable: boolean;
  /**
   * What the inscribe WOULD actually spend, after the explicit pick is
   * honoured, and the verdict that goes with it. `fundingRecommendation`
   * answers "what would we choose"; these answer "what happens if you press
   * the button", which is the question a CTA is gated on.
   */
  /**
   * Carries the coin's scan bucket and the assets the scan named on it
   * (`assets`): what an `asset-notice` must show, read off the coin that will
   * be spent, never off `fundingRecommendation.recommended`.
   */
  resolvedFundingUtxo: (TxnOutput & AnnotatedFundingUtxo) | null;
  /**
   * `null` when nothing resolves: no preview, or the last recompute failed
   * (`userMessage` says why). A CTA is live only on `'ready'` or
   * `'asset-notice'`.
   */
  resolvedFundingStatus: InscribeFundingStatus | null;
  /**
   * What to tell the person when nothing covers: the case, the amount to
   * send and where (`insufficientFunds`). Set exactly when `resolvedFundingStatus` is
   * `insufficient` and the wallet's address is known; an agent reads the same.
   */
  insufficientFunds: InsufficientFunds | null;
  /**
   * A coin the inscription would spend for its own sake (the chosen sat's
   * coin, a satpoint or a parent coin) that may not be spent, and why
   * (`checkActionInputs`). Set together with `resolvedFundingStatus: null`, so
   * the CTA is off without anyone calling `mint()`; cleared by the next
   * recompute that gets past the check.
   */
  actionInputRefusal: ActionInputRefusal | null;
  /**
   * What the inscription would move off the coins it spends for its own
   * sake beyond the chosen sat, to be confirmed before the click: one
   * checkbox per request, unticked at first, labelled with its `statements`
   * word for word. Set from the last preview, or from its refusal while a
   * confirmation is missing (then `actionInputRefusal` is set too). Empty
   * when nothing leaves.
   */
  assetConsentRequests: AssetConsentRequest[];
  /** True when every request in `assetConsentRequests` is confirmed by `setAssetConsents`. The CTA needs it true. */
  assetConsentGiven: boolean;
  /**
   * What the new inscription lands on where that stays the wallet's own (a
   * reinscription, the sat of a cat), one line each: shown as information,
   * never in the warning style and never a gate. Empty otherwise.
   */
  landingInfo: string[];
  /** The lines of `landingInfo` with the assets behind every count (`LandingInfoFields.landingInfoDetails`). */
  landingInfoDetails: ToldSentence[];
  /**
   * Why `resolvedFundingUtxo` is not plain bitcoin, from `pickedFundingStatus`:
   * `named-assets`, `unnamed-assets` or `unknown-content`. Null when it is
   * clean or no coin resolves. The notice's title reads this.
   */
  resolvedFundingCause: ExpertRequiredCause | null;
  /**
   * What `resolvedFundingUtxo`'s commit pays over the rate: its preview's
   * `absorbedSubDustSats`, the same figure as its row in `candidateFees`.
   * `null` while no coin resolves or it has no preview.
   */
  resolvedAbsorbedSubDustSats: number | null;
  /**
   * Set when the coin the user PICKED is not the coin that will be spent,
   * with the reason: `gone` (no longer among the candidates) or
   * `below-requirement` (still there, no longer covers at this rate).
   * Cleared the moment the selection changes, and by `setWallet` and `reset`.
   * `null` while no funding requirement is measurable (no content yet): there
   * is then no recommendation to replace the pick with.
   *
   * `selectedUtxo` records what was asked for, so without this a consumer
   * renders the resolved coin, is correct about the spend, and silently moves
   * the user onto a different coin than the one they chose.
   */
  droppedSelection: DroppedSelection | null;
  /** The developer-facing failure text, for logs and existing error handling. */
  errorMessage: string | null;
  /**
   * The same failure written for the person inscribing. `null` exactly when
   * `errorMessage` is, and never the raw text, so a screen can show this and
   * never need a fallback.
   */
  userMessage: string | null;
  /** The assets behind every count in `userMessage` (`ToldSentence.counts`), shown next to it; empty when it counts nothing. */
  userMessageCounts: SentenceCount[];
  /** `userMessage` for `sentenceWithFiat`, which adds the value of each amount of money in it in the visitor's currency; empty when there is none. */
  userMessageParts: SentencePart[];
  /**
   * The kind of failure, set exactly when `errorMessage` is: the code of an
   * `InscribeInputError`, else the code the cat21 orchestrators give for the
   * same failure (`unknown` for a text no rule names).
   */
  failureCode: InscribeFailureCode | null;
  /** What went out. Its ids are the ones that count now: they change when the wallet replaced the first transaction and the second one was made again. */
  successResult: InscribeAndBroadcastResult | null;
  /**
   * The inscribes of exactly this content that may have been sent
   * (`OpenSends.openInscribes`). While there is one, the page shows the
   * `warning` of `REPEAT_INSCRIBE` with its checkbox, and `mint()` needs these
   * ids as `repeats`.
   */
  openInscribes: readonly string[];
  /** To be shown with the result until the first transaction is in a block, otherwise null: the `feeWarning` of its entry in `OpenSends`. */
  feeWarning: string | null;
  /** Non-null while the wallet is being asked to sign; see `InscribeSigningStep`. */
  signing: InscribeSigningStep | null;
  /**
   * Whether the last try gave the commit to a wallet outside the browser, which
   * can send it by itself. Always false with a wallet in the browser. For
   * `inscribeSentNothing(error, commitHandedOut)`. It stands until the next try;
   * `reset()` leaves it, because the commit stays out.
   */
  commitHandedOut: boolean;
  /**
   * What `compressBody` saved, `null` when nothing is being compressed. For a
   * batch it is the total over every entry that compresses.
   */
  compression: InscribeCompression | null;
  /**
   * The coin padding a chosen sat's alignment output, `null` when the sat needs
   * no padding. Sourced by the orchestrator unless `paddingUtxo` was set.
   */
  padding: InscribePadding | null;
  /**
   * The parents a batch's `parentIds` resolved to, `null` when none were named.
   * The reveal spends each and hands it straight back.
   */
  parents: ReadonlyArray<InscribeResolvedParent> | null;
  /**
   * The reveal's weight against the relay limit for the current content and
   * fee rate, single or batch alike. `tooHeavy` is the same verdict the build
   * applies, and with it `userMessage` says so and no coin is offered. `null`
   * until there is something to measure.
   */
  revealWeight: RevealWeightVerdict | null;
  /**
   * The price while no wallet is connected: the held content or batch, its
   * compression included, simulated for the shared pre-connect wallet
   * (`preConnectWallet`) at the fee rate, as `estimateInscribeBeforeConnect`
   * does. `null` once a wallet is set (the coin rows carry the exact price),
   * without a fee rate or content, and for content that cannot be built,
   * where `userMessage` says why.
   *
   * A sat target or padding coin is left out, because both are wallet coins.
   * A batch naming parents or in `satpoints` mode spends wallet coins in its
   * reveal and has no estimate.
   */
  preConnectEstimate: InscribeBeforeConnectEstimate | null;
}

/** Shown when the failure is a defect rather than something the person entered. */
const EMPTY_RECOMMENDATION = emptyRecommendation<TxnOutput & AnnotatedFundingUtxo>();
/** A snapshot write: the three failure fields only together. */
type InscribePatch = Partial<Omit<InscribeSnapshot, 'errorMessage' | 'userMessage' | 'failureCode'>> & InscribeFailurePatch;

const INSUFFICIENT_RECOMMENDATION = insufficientRecommendation<TxnOutput & AnnotatedFundingUtxo>();

/**
 * Several inscriptions in one commit and reveal, ord's batch. Entries use the
 * same `source` union as a single inscription; the mode decides where each
 * lands (see `BatchInscribeMode`). With `parents`, or in `satpoints` mode, the
 * reveal spends wallet UTXOs, so the wallet signs twice.
 */
export interface InscribeBatchContent {
  mode: BatchInscribeMode;
  inscriptions: ReadonlyArray<{
    source: InscribeSource;
    contentEncoding?: InscriptionContentEncoding;
    metadata?: Uint8Array;
    metaprotocol?: string;
    title?: string;
    traits?: InscriptionPropertiesInput['traits'];
    gallery?: InscriptionPropertiesInput['gallery'];
    compressProperties?: boolean;
    /** Compress this entry's body, as on a single inscription. */
    compressBody?: boolean;
    /** Rune-name commitment (tag 0x0d). */
    rune?: bigint;
    /** Note (tag 0x0f). */
    note?: string;
    /** Further ord tags, checked as on a single inscription; a pointer is refused (the batch writes it). */
    envelopeFields?: ReadonlyArray<OrdEnvelopeField>;
    /** Where this inscription goes; `separate-outputs` and `satpoints` only. */
    destination?: string;
    /** The wallet UTXO this inscription's sat sits on; `satpoints` mode only. */
    satpoint?: ChildRevealParent['utxo'];
  }>;
  /** Parents spent and returned by the reveal, named in every envelope. */
  parents?: ReadonlyArray<BatchParent>;
  /**
   * Parents named by inscription id; the orchestrator asks ord where each one
   * sits and builds the input itself, putting what it found on
   * `snapshot.parents`. Needs `deps.ordBaseUrl` and the wallet's
   * `ordinalsPublicKey`. Ignored when `parents` is given.
   */
  parentIds?: ReadonlyArray<string>;
  /** Postage per inscription. Default 546; not allowed in `satpoints` mode. */
  postageSats?: number;
  /** Where inscriptions without their own destination go. Defaults to the wallet's ordinals address. */
  recipient?: string;
  tip?: { address: string; value: number };
  commitFeeRatePerVbyte?: number;
  minimalTagPush?: boolean;
}

/** The builder inputs for a content's source and sat target. */
function contentInputs(content: InscribeContent): {
  body?: Uint8Array; contentType?: string; delegate?: string;
  satOffset?: number; satSource?: InscribeSatSource;
} {
  const source = content.source.kind === 'file'
    ? { body: content.source.body, contentType: content.source.contentType }
    : { delegate: content.source.delegate };
  const target = content.satTarget;
  const sat = target === undefined
    ? {}
    : target.kind === 'in-funding'
      ? { satOffset: target.offset }
      : { satSource: { ...target.utxo, offset: target.offset } };
  return { ...source, ...sat };
}

/**
 * The wallet coins a single inscription spends for its own sake: the coin
 * holding the chosen sat and the padding coin, given or chosen. Each must
 * pass `checkActionInputs`.
 */
function singleActionInputs(ready: InscribeContent): ActionInputExpectation[] {
  const target = ready.satTarget;
  return [
    ...(target?.kind === 'in-utxo'
      ? [{ role: 'sat-source' as const, txid: target.utxo.txid, vout: target.utxo.vout, offset: target.offset }]
      : []),
    ...(ready.paddingUtxo ? [{ role: 'padding' as const, txid: ready.paddingUtxo.txid, vout: ready.paddingUtxo.vout, offset: -1 }] : []),
  ];
}

/**
 * The wallet coins a batch spends for its own sake: every parent and every
 * satpoint coin, the parents first.
 */
function batchActionInputs(ready: InscribeBatchContent): ActionInputExpectation[] {
  return [
    ...(ready.parents ?? []).map((parent): ActionInputExpectation => ({
      role: 'parent', txid: parent.utxo.txid, vout: parent.utxo.vout, offset: -1, parentInscriptionId: parent.id,
    })),
    ...ready.inscriptions.flatMap((entry, i): ActionInputExpectation[] => (entry.satpoint
      ? [{ role: 'satpoint', txid: entry.satpoint.txid, vout: entry.satpoint.vout, offset: 0, inscriptionNumber: i + 1 }]
      : [])),
  ];
}

/**
 * What a refusal after pricing leaves in the snapshot. The recommendation
 * and its candidates always stay, so a page can offer another coin. The fee
 * rows stay only when the refused coin is the funding coin: every other
 * coin is still a way to pay. A refused action input (the chosen sat's coin,
 * a satpoint coin) blocks the inscription itself, so no row prices it.
 */
function keptOnRefusal(
  err: unknown,
  simulations: InscribeSnapshot['simulations'],
  fundingRecommendation: InscribeSnapshot['fundingRecommendation'],
): Pick<InscribeSnapshot, 'simulations' | 'fundingRecommendation'> {
  const fundingRefused = err instanceof InscribeInputError && (err.details as { role?: unknown }).role === 'funding';
  return { simulations: fundingRefused ? simulations : [], fundingRecommendation };
}


/** The confirmation state a refusal leaves in the snapshot: its requests, not yet confirmed, and the information lines beside them. */
function consentStateOf(err: unknown): Pick<InscribeSnapshot, 'assetConsentRequests' | 'assetConsentGiven' | keyof LandingInfoFields> {
  if (!(err instanceof InscribeInputError)) return { assetConsentRequests: [], assetConsentGiven: true, ...landingInfoFields([]) };
  const requests = consentRequestsOf(err);
  return { assetConsentRequests: requests, assetConsentGiven: requests.length === 0, ...landingInfoOf(err) };
}

/** The batch builder's args for a wallet + fee rate. */
function batchArgs(
  batch: InscribeBatchContent,
  wallet: InscribeWalletContext,
  feeRate: number,
  network: Network,
  paymentOutput: TxnOutput,
): CreateBatchInscribeTransactionsArgs & { parents: ReadonlyArray<BatchParent> } {
  return {
    mode: batch.mode,
    inscriptions: batch.inscriptions.map(entry => ({
      ...entry,
      ...contentInputs({ source: entry.source } as InscribeContent),
    })),
    parents: batch.parents ?? [],
    postageSats: batch.postageSats,
    recipientAddress: batch.recipient ?? wallet.ordinalsAddress,
    paymentOutput,
    paymentPublicKey: hex.decode(wallet.paymentPublicKey),
    paymentAddress: wallet.paymentAddress,
    feeRatePerVbyte: feeRate,
    commitFeeRatePerVbyte: batch.commitFeeRatePerVbyte,
    tip: batch.tip,
    minimalTagPush: batch.minimalTagPush,
    walletType: wallet.type,
    network,
  };
}

/** Deterministic dummy x-only pubkey — only sizes the envelope (all 32-byte keys equal). */
const DUMMY_PUBKEY_XONLY = new Uint8Array(32).fill(0x02);


function withoutWalletCoins(content: InscribeContent): InscribeContent {
  const { satTarget: _satTarget, paddingUtxo: _paddingUtxo, ...rest } = content;
  return rest;
}

export class InscribeMintOrchestrator {
  /* jscpd:ignore-start -- per-operation orchestrator state and operational body, deliberately
     mirrored across the mint / transfer / bid / inscribe orchestrators: the same shape of
     held state plus setters, setWallet / loadUtxos, recompute, batch and the operation method,
     each driving its own per-operation snapshot and core flow (inscribe on its distinct
     commit+reveal fee model). Per the typed-triple rule these are parallel public surfaces,
     not a shared base. The reactive plumbing they shared is in orchestrator-support; what
     stays is marked, not extracted. */
  private wallet: InscribeWalletContext | null = null;
  private readonly signature = new OpenSignature(() => this.wallet);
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
  /**
   * The funding requirement the current `fundingRecommendation` was decided
   * against, written in the same step. `mint()` resolves the pick with it, so
   * the coin spent is the one the snapshot's verdict described. `null` when
   * no requirement could be measured.
   */
  /** The person's confirmations of what leaves with the action inputs (`setAssetConsents`). */
  private readonly consents = new GivenConsents();
  private readonly previewReads = new PreviewReads();
  private fundingTarget: number | null = null;
  // Compressing is the expensive step, so each body's result is kept until the
  // body itself goes away: recompute runs on every fee-rate change and mint
  // needs the exact bytes the preview priced.
  private readonly compressedBodies = new WeakMap<Uint8Array, Map<string, OrdCompressedBody>>();
  // Classifying a coin is a network round trip, and recompute runs on every
  // fee-rate change, so each verdict is kept for the session.
  private readonly scanVerdicts = new Map<string, boolean>();
  // Replaced, never emptied: a lookup that is still out fills the map it was started with.
  private resolvedParents = new Map<string, BatchParent>();
  private readonly store = new SnapshotStore<InscribeSnapshot>({
    state: 'idle',
    requestLeftOpen: null,
    isSigned: false,
    feeRate: null,
    selectedUtxo: null,
    content: null,
    batch: null,
    simulations: [],
    candidateFees: [],
    fundingRecommendation: EMPTY_RECOMMENDATION,
    recommendedUsable: true,
    resolvedFundingUtxo: null,
    resolvedAbsorbedSubDustSats: null,
    previewUpToDate: false,
    resolvedFundingStatus: 'scanning', insufficientFunds: null, resolvedFundingCause: null, actionInputRefusal: null, assetConsentRequests: [], assetConsentGiven: true, ...landingInfoFields([]),
    droppedSelection: null,
    ...NO_TX_FAILURE,
    canRetryAsIs: false,
    userMessageParts: [],
    successResult: null,
    openInscribes: [],
    feeWarning: null,
    signing: null,
    commitHandedOut: false,
    compression: null,
    padding: null,
    parents: null,
    revealWeight: null,
    preConnectEstimate: null,
  }, (hasAudience) => {
    this.watch.setAudience(hasAudience);
    this.unfollow?.();
    this.unfollow = hasAudience ? this.deps.openSends.subscribe(() => this.followOpenSends()) : null;
  });
  /** Ends following the page's list of open sends, which goes on only while somebody listens here. */
  private unfollow: (() => void) | null = null;
  /** Current snapshot; writes go only through `patch`. */
  private get snap(): InscribeSnapshot {
    return this.store.snapshot;
  }

  constructor(private readonly deps: InscribeOrchestratorDeps) {
    this.coins = new PaymentCoins({
      getUtxos: (address) => deps.getUtxos(address),
      txStatus: (txid) => deps.transport.txStatus(txid),
      adoptKept: async () => { await Promise.all([adoptKeptSpends(deps.transport.history, deps.network), deps.openSends.adopt(deps.transport.history, deps.network, coinReaderOf(deps))]); },
    });
    this.watch = new OwnSpendWatch({ network: deps.network, txStatus: (txid) => deps.transport.txStatus(txid), doubted: () => this.coins.doubted, reload: () => this.reloadCoins() });
  }

  getSnapshot(): InscribeSnapshot {
    return this.store.snapshot;
  }

  /**
   * Subscribe to snapshot changes. Fires immediately with the current snapshot,
   * then on every change. Returns an unsubscribe fn, bind in one line.
   */
  subscribe(listener: (s: InscribeSnapshot) => void): () => void {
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

  /** Set (or clear) the connected wallet. On a genuine change, resets + refetches. */
  async setWallet(wallet: InscribeWalletContext | null): Promise<void> {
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
    const failure: InscribePatch = keepsFailure ? {} : NO_TX_FAILURE;
    this.patch({ previewUpToDate: false, assetConsentRequests: [], assetConsentGiven: true });
    {
      const content = this.snap.content && withoutWalletCoins(this.snap.content);
      this.patch({ selectedUtxo: null, droppedSelection: null, content, batch: null, ...failure, successResult: null, compression: null, padding: null, parents: null, preConnectEstimate: null });
    }
    if (!wallet) {
      this.coins.clear();
      this.patch({
        simulations: [], fundingRecommendation: EMPTY_RECOMMENDATION,
        resolvedFundingUtxo: null, resolvedFundingStatus: 'scanning', resolvedFundingCause: null, actionInputRefusal: null, assetConsentRequests: [], assetConsentGiven: true, ...landingInfoFields([]), revealWeight: null,
        ...(keepsFailure ? {} : { state: 'idle' as const }),
      });
      // Back to the pre-connect price for the content still held.
      await this.recompute();
      return;
    }
    await this.loadUtxos(wallet);
  }

  private async loadUtxos(wallet: InscribeWalletContext): Promise<void> {
    // Invalidate any in-flight recompute BEFORE the first await, not only
    // via the one at the end: the catch below returns early, so on a failed
    // load a recompute started by an earlier input would still hold a valid
    // seq, land afterwards, and patch stale rows over an emptied utxo set.
    this.recomputeSeq++;
    this.patch({ state: 'loading-utxos' });
    this.resolvedParents = new Map();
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

  /** When a failure on screen gives the form back. */
  private readonly exit = new ErrorExit();

  /**
   * The person's confirmations of `assetConsentRequests`: one per ticked
   * checkbox. Empty withdraws them. A confirmation binds to the request it was
   * given for; a later change to what leaves, or where to, needs a new one.
   */
  setAssetConsents(consents: ReadonlyArray<AssetConsent>): void {
    if (this.consents.set(consents)) this.exit.inputChanged();
    // A checkbox confirms the preview on the page, so no index is asked, unless a click has read the coins since.
    void this.recompute(this.previewReads.repeating());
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

  setContent(content: InscribeContent | null): void {
    // The same content again, with no batch to clear, changes nothing.
    if (this.snap.batch === null && sameInput(content, this.snap.content)) return;
    this.patch({ content, batch: null });
    this.inputChanged();
    void this.recompute();
  }

  /**
   * Inscribe several at once (ord's batch) instead of one. Clears any single
   * content; `mint()` then builds the batch. With parents, or in `satpoints`
   * mode, the wallet signs twice and the snapshot's `signing` says so.
   */
  setBatch(batch: InscribeBatchContent | null): void {
    if (this.snap.content === null && sameInput(batch, this.snap.batch)) return;
    this.patch({ batch, content: null });
    this.inputChanged();
    void this.recompute();
  }

  /**
   * Execute the inscribe: pick via `resolveFundingPick` (the explicit override
   * while it still covers, else the recommended coin on `auto` and on
   * `asset-notice`, never an asset coin on `expert-required` unless the user
   * chose it), then `inscribeAndBroadcast` (build commit + reveal,
   * wallet-sign the commit's single funding input, broadcast both).
   * Watch-only wallets bridge through `promptForSignedPsbt`.
   *
   * Do not call a setter between the user's click and this call; gate the
   * action on `previewUpToDate` instead. A setter there starts a new
   * recompute, and the call is refused as `FundingPreviewStaleError`.
   */
  async mint(
    promptForSignedPsbt?: (unsigned: { base64: string; hex: string }) => Promise<string>,
    { repeats = [] }: { repeats?: readonly string[] } = {},
  ): Promise<InscribeAndBroadcastResult> {
    // A sat inside the funding coin needs that coin chosen explicitly; with no
    // choice at all the answer is the same whatever the preview says, so it
    // comes before the preview check.
    if (this.snap.content?.satTarget?.kind === 'in-funding' && this.snap.selectedUtxo === null) {
      this.refuseSatWithoutSelection();
    }
    refuseStalePreview(this.settledSeq, this.recomputeSeq, this.snap.selectedUtxo, (failure) => this.patch({ ...failure }), this.changedThisTick);
    this.previewReads.clicked();
    this.assertRepeatConfirmed(repeats);
    // What this mint finds out is shown only while the form is the one it was started from.
    const seq = this.recomputeSeq;
    // A refused coin stops the mint with its own reason, before any funding
    // logic runs against the empty recommendation the refusal left.
    const refusal = this.snap.actionInputRefusal;
    if (refusal !== null) {
      failInscribe(refusal.code, `${refusal.role} ${refusal.outpoint} is refused: ${refusal.userMessage}`, { text: refusal.userMessage, counts: refusal.userMessageCounts },
        { role: refusal.role, outpoint: refusal.outpoint, ...(refusal.assets ? { assets: refusal.assets } : {}) });
    }
    const wallet = this.wallet;
    const feeRate = this.snap.feeRate;
    const content = this.snap.content;
    const batch = this.snap.batch;
    const rec = this.snap.fundingRecommendation;
    // The same resolution as the snapshot's `resolvedFundingUtxo`, against the
    // target of the recompute that produced `rec`, with the selection read
    // now. On `asset-notice` that is the recommended asset coin, spent after
    // the notice the enabled CTA carries. With no measured target (no content
    // yet) there is no recommendation to fall back to, so only an explicit
    // pick can stand.
    const selected: TxnOutput | null = this.fundingTarget === null
      ? this.snap.selectedUtxo
      : resolveFundingPick(rec, this.fundingTarget, this.snap.selectedUtxo);
    assertPinnedFundingResolved(this.snap.selectedUtxo, selected, rec, this.fundingTarget);
    await assertPinnedContentFresh(this.snap.selectedUtxo, this.deps.scan, rec, () => void this.recompute());

    if (!wallet) throw new Error('No wallet connected');
    if (!feeRate) throw new Error('No fee rate set');
    const satInSelected = content?.satTarget?.kind === 'in-funding';
    const pickIsSelection = selected !== null && this.snap.selectedUtxo !== null
      && selected.txid === this.snap.selectedUtxo.txid && selected.vout === this.snap.selectedUtxo.vout;
    if (satInSelected && !pickIsSelection) {
      // The automatic pick would put the inscription on a sat of another coin.
      this.refuseSatWithoutSelection();
    }
    if (!selected) {
      // Without content nothing is priced and no coin is checked, so there is no funding answer to wait for.
      throw unfundedError(content || batch ? this.snap.resolvedFundingStatus : null, rec, 'No UTXO selected', content || batch ? this.previewError : null);
    }
    if (!content && !batch) throw new Error('No inscription content set');
    if (batch) return this.mintBatch(seq, wallet, feeRate, batch, selected, repeats, promptForSignedPsbt);
    if (!content) throw new Error('No inscription content set');
    const about: InscribeAttempt = { contentId: inscribeContentId(content), payer: wallet.paymentAddress, commitHex: null, exported: null, remaker: null, wayBack: null, keep: null, isWalletAsked: false };
    await this.ensureBrotli(content);
    // Compressing is cached per body, so this is the same bytes the preview
    // priced rather than a second run of the encoder.
    let ready = await this.resolveCompression(content, seq);
    ready = await this.resolvePadding(ready, wallet, seq, this.deps.scan);
    let leavings: InscribeLeaving[];
    try {
      ({ leavings } = await readActionInputs(this.deps.scan, this.deps.catUtxoContent, singleActionInputs(ready)));
    } catch (err) {
      this.reportMintRefusal(err, seq);
      throw err;
    }

    this.exit.clear();
    this.patch({
      state: 'minting',
      ...NO_TX_FAILURE,
      successResult: null,
      signing: { step: 1, of: walletPromptsFor(ready), what: 'commit' },
      commitHandedOut: false,
    });
    try {
      const result = await this.signature.run(wallet, async (beforeSending, _, allSigned) => {
        const all = await this.withFundingSingle(leavings, ready, selected);
        this.assertCoinsUnspent(selected, singleActionInputs(ready));
        this.assertRepeatConfirmed(repeats, about.contentId);
        return firstValueFrom(
          inscribeAndBroadcast({
            ...this.singleArgs(ready, wallet, feeRate, selected),
            actionInputs: { leavings: all, assetConsents: this.consents.given, ownAddresses: [wallet.ordinalsAddress] },
            transport: this.deps.transport,
            beforeSending,
            onAllSigned: () => {
              allSigned();
              this.patch({});
            },
            contentId: about.contentId,
            onWalletAsked: () => { about.isWalletAsked = true; },
            onRemaker: (remaker) => { about.remaker = remaker; },
            onSetAside: (setAside) => { about.wayBack = this.wayBackOf(setAside, wallet); },
            onKeeper: (keep) => { about.keep = keep; },
            onCommitSigned: (signedHex) => { about.commitHex = signedHex; },
            onCommitHandedOut: (kept) => {
              about.exported = kept;
              this.patch({ commitHandedOut: true });
            },
            promptForSignedPsbt: promptForSignedPsbt && ((unsigned) => from(promptForSignedPsbt(unsigned))),
          }),
        );
      });
      this.reportSent(about, result);
      this.patch({ state: 'success', successResult: result, signing: null });
      return result;
    } catch (err) {
      this.reportMintFailure(err, about, seq);
      throw err;
    }
  }

  /** The last look before a wallet is asked to sign: another form of the page may have spent a coin since the preview. */
  private assertCoinsUnspent(funding: TxnOutput, inputs: ReadonlyArray<ActionInputExpectation>): void {
    inputs.forEach(assertNotOwnSpend);
    assertPickUnspent(funding, this.snap.fundingRecommendation);
  }

  /** Shows why a mint failed, and prices anew when another form of the page has spent a coin of this list. */
  private reportMintFailure(err: unknown, about: InscribeAttempt, seq: number): void {
    if (!about.isWalletAsked && this.reportMintRefusal(err, seq)) return;
    const failure = isFundingSelectionChangedError(err)
      ? outpointSpentFailure(err.message, err.message)
      : inscribeFailure(err, failureAfter(this.snap.commitHandedOut));
    this.reportOpen(err, failure.userMessage, failure.failureCode, about);
    const nothingSent = inscribeSentNothing(err, this.snap.commitHandedOut);
    // The commit's reason goes first: a reveal is refused for a refused commit alone.
    const checks = failure.failureCode === 'package-rejected' && err instanceof InscribeInputError ? err.details['checks'] as readonly PackageAcceptResult[] : [];
    const refusedFor = checks.flatMap((check) => check['reject-reason'] ?? [])[0];
    this.patch({ state: 'error', ...failure, signing: null, canRetryAsIs: retryAsIs({ failureCode: failure.failureCode, nothingSent, refusedFor }) });
    this.exit.attemptFailed({ mayBeOut: !nothingSent, coinGone: failure.failureCode === 'outpoint-spent' });
    if (this.coins.isOutdated) void this.recompute();
  }

  /** The engine's args for a single inscription with this content, wallet, fee rate and funding coin. */
  private singleArgs(ready: InscribeContent, wallet: InscribeWalletContext, feeRate: number, selected: TxnOutput): Omit<InscribeAndBroadcastArgs, 'transport' | 'actionInputs'> {
    return {
      walletType: wallet.type,
      paymentOutput: selected,
      paymentPublicKey: hex.decode(wallet.paymentPublicKey),
      paymentAddress: wallet.paymentAddress,
      ordinalsAddress: wallet.ordinalsAddress,
      recipientAddress: ready.recipient ?? wallet.ordinalsAddress,
      ...contentInputs(ready),
      envelopeFields: ready.envelopeFields,
      feeRatePerVbyte: feeRate,
      tip: ready.tip,
      note: ready.note,
      contentEncoding: ready.contentEncoding,
      pointer: ready.pointer,
      metadata: ready.metadata,
      metaprotocol: ready.metaprotocol,
      rune: ready.rune,
      properties: ready.properties,
      propertyEncoding: ready.propertyEncoding,
      minimalTagPush: ready.minimalTagPush,
      title: ready.title,
      traits: ready.traits,
      gallery: ready.gallery,
      compressProperties: ready.compressProperties,
      postageSats: ready.postageSats,
      paddingUtxo: ready.paddingUtxo,
      commitFeeRatePerVbyte: ready.commitFeeRatePerVbyte,
      network: this.deps.network,
    };
  }

  /**
   * What leaves with the action inputs of a single inscription, checked on
   * the transactions the resolved coin builds. Without a coin there is no
   * destination to confirm, so a coin with something leaving stays refused.
   */
  private consentedSingle(leavings: InscribeLeaving[], chosenRareSat: ChosenRareSat | null, ready: InscribeContent, wallet: InscribeWalletContext, feeRate: number, coin: TxnOutput | null): ConsentedLanding {
    if (leavings.length === 0 && !chosenRareSat) return nothingLands();
    if (!coin) {
      if (leavings.length > 0) throw leavings[0].refusal;
      return nothingLands();
    }
    const args = this.singleArgs(ready, wallet, feeRate, coin);
    return consentedLanding(
      leavings,
      inscribeFlowOf(createInscribeTransactionsOf(args), this.deps.network),
      inscribeConsentContext({
        action: 'inscribe',
        network: this.deps.network,
        paymentAddress: wallet.paymentAddress,
        ownAddresses: [wallet.ordinalsAddress],
        spentCoinScripts: args.satSource ? [args.satSource.scriptPubKey] : [],
        tipAddress: args.tip && args.tip.value > 0 ? args.tip.address : null,
      }),
      chosenRareSat,
      this.consents.given,
    );
  }

  /**
   * The action inputs' leavings plus what already sits on the funding coin's
   * sat the inscription goes onto (its first, or the chosen one inside it) and
   * everything elsewhere on it. With a sat source the inscription goes onto
   * that coin, and the funding coin is followed all the same.
   */
  private async withFundingSingle(leavings: InscribeLeaving[], ready: InscribeContent, coin: (TxnOutput & { bucket?: string }) | null, port: CatUtxoContentPort = this.deps.catUtxoContent): Promise<InscribeLeaving[]> {
    const inputs = contentInputs(ready);
    if (!coin) return leavings;
    const funding = await readFundingLanding(coin, inputs.satSource ? null : inputs.satOffset ?? 0, 'inscribe', port);
    return funding ? [...leavings, funding] : leavings;
  }

  /** The same for a batch: the funding coin's first sat carries the first inscription; in satpoints mode none of its sats does. */
  private async withFundingBatch(leavings: InscribeLeaving[], ready: InscribeBatchContent, coin: (TxnOutput & { bucket?: string }) | null, port: CatUtxoContentPort = this.deps.catUtxoContent): Promise<InscribeLeaving[]> {
    if (!coin) return leavings;
    const funding = await readFundingLanding(coin, ready.mode === 'satpoints' ? null : 0, 'inscribe', port);
    return funding ? [...leavings, funding] : leavings;
  }

  /** The same for a batch: its satpoint coins, checked on the build for the resolved coin. */
  private consentedBatch(leavings: InscribeLeaving[], chosenRareSat: ChosenRareSat | null, ready: InscribeBatchContent, wallet: InscribeWalletContext, feeRate: number, coin: TxnOutput | null): ConsentedLanding {
    if (leavings.length === 0 && !chosenRareSat) return nothingLands();
    if (!coin) {
      if (leavings.length > 0) throw leavings[0].refusal;
      return nothingLands();
    }
    const args = batchArgs(ready, wallet, feeRate, this.deps.network, coin);
    // The same builder the engine signs: with wallet inputs (parents,
    // satpoints) the child build, otherwise the plain batch.
    const built = args.parents.length > 0 || args.mode === 'satpoints'
      ? createBatchChildInscribeTransactions(args)
      : createBatchInscribeTransactions({ ...args, walletType: wallet.type });
    return consentedLanding(
      leavings,
      inscribeFlowOf(built, this.deps.network),
      inscribeConsentContext({
        action: 'inscribe',
        network: this.deps.network,
        paymentAddress: wallet.paymentAddress,
        ownAddresses: [wallet.ordinalsAddress],
        spentCoinScripts: ready.inscriptions.flatMap((entry) => (entry.satpoint ? [entry.satpoint.scriptPubKey] : [])),
        tipAddress: args.tip && args.tip.value > 0 ? args.tip.address : null,
      }),
      chosenRareSat,
      this.consents.given,
    );
  }

  /**
   * A coin refused at mint gets the snapshot a refused recompute gets: the
   * CTA off (`resolvedFundingStatus: null`), the refusal and its text, and the
   * flow left `ready` for the person to change the coin. Any other error is
   * left to the caller. `seq` is the form the mint was started from.
   */
  private reportMintRefusal(err: unknown, seq: number): boolean {
    const refusal = err instanceof InscribeInputError ? actionInputRefusalOf(err) : null;
    if (refusal === null) return false;
    if (refusal.role === 'parent') this.resolvedParents = new Map();
    if (seq !== this.recomputeSeq) {
      // Before the wallet part began, the form was free to follow the change by itself.
      if (this.snap.state === 'minting') this.showCurrentForm();
      return true;
    }
    this.patch({
      state: 'ready',
      signing: null,
      simulations: [],
      fundingRecommendation: EMPTY_RECOMMENDATION,
      resolvedFundingUtxo: null,
      resolvedFundingStatus: null,
      resolvedFundingCause: null,
      actionInputRefusal: refusal,
      ...consentStateOf(err),
      errorMessage: errorMessage(err),
      userMessage: refusal.userMessage,
      userMessageCounts: refusal.userMessageCounts,
      failureCode: refusal.code,
    });
    this.consents.refused();
    return true;
  }

  /**
   * Build, sign and broadcast a batch. With parents, or in `satpoints` mode,
   * the wallet signs twice: the commit, then the reveal's wallet inputs; the
   * snapshot's `signing` announces each before it happens.
   */
  private async mintBatch(
    seq: number,
    wallet: InscribeWalletContext,
    feeRate: number,
    batch: InscribeBatchContent,
    selected: TxnOutput,
    repeats: readonly string[],
    promptForSignedPsbt?: (unsigned: { base64: string; hex: string }) => Promise<string>,
  ): Promise<InscribeAndBroadcastResult> {
    const about: InscribeAttempt = { contentId: inscribeBatchContentId(batch), payer: wallet.paymentAddress, commitHex: null, exported: null, remaker: null, wayBack: null, keep: null, isWalletAsked: false };
    const prompts = (batch.parents?.length ?? batch.parentIds?.length ?? 0) > 0 || batch.mode === 'satpoints' ? 2 : 1;
    const revealFirst = prompts === 2 && firstSignedBy(wallet.type) === 'reveal';
    const asked: ReadonlyArray<InscribeSigningStep['what']> = revealFirst ? [revealSignatureKind(batch), 'commit'] : ['commit', revealSignatureKind(batch)];
    this.exit.clear();
    this.patch({
      state: 'minting',
      ...NO_TX_FAILURE,
      successResult: null,
      signing: { step: 1, of: prompts, what: asked[0] },
      commitHandedOut: false,
    });
    try {
      const result = await this.signature.run(wallet, async (beforeSending, beforeNextRequest, allSigned) => {
        await this.ensureBatchBrotli(batch);
        let ready = await this.resolveBatchCompression(batch, seq);
        const inputs = await this.readBatchInputs(ready, wallet, seq, this.deps);
        ready = inputs.ready;
        const { leavings } = inputs;
        const args = batchArgs(ready, wallet, feeRate, this.deps.network, selected);
        const all = await this.withFundingBatch(leavings, ready, selected);
        this.assertCoinsUnspent(selected, batchActionInputs(ready));
        this.assertRepeatConfirmed(repeats, about.contentId);
        // A reveal that spends the wallet's own inputs is a second request;
        // nothing is sent until both are signed. Marking the step between them
        // works for every wallet, including those that sign without a prompt
        // callback.
        return firstValueFrom(
          inscribeBatchAndBroadcast({
            ...args,
            ordinalsAddress: wallet.ordinalsAddress,
            actionInputs: { leavings: all, assetConsents: this.consents.given, ownAddresses: [wallet.ordinalsAddress] },
            walletType: wallet.type,
            parents: args.parents.length > 0 ? args.parents : undefined,
            transport: this.deps.transport,
            beforeSending,
            onAllSigned: () => {
              allSigned();
              this.patch({});
            },
            beforeNextRequest: () => {
              beforeNextRequest();
              this.patch({ signing: { step: 2, of: 2, what: asked[1] } });
            },
            contentId: about.contentId,
            onWalletAsked: () => { about.isWalletAsked = true; },
            onRemaker: (remaker) => { about.remaker = remaker; },
            onSetAside: (setAside) => { about.wayBack = this.wayBackOf(setAside, wallet); },
            onKeeper: (keep) => { about.keep = keep; },
            onCommitSigned: (signedHex) => { about.commitHex = signedHex; },
            onCommitHandedOut: (kept) => {
              about.exported = kept;
              this.patch({ commitHandedOut: true });
            },
            promptForSignedPsbt: promptForSignedPsbt && ((unsigned) => from(promptForSignedPsbt(unsigned))),
          }),
        );
      });
      this.resolvedParents = new Map(); // the reveal moved every parent to a new coin
      this.reportSent(about, result);
      this.patch({ state: 'success', successResult: result, signing: null });
      return result;
    } catch (err) {
      this.reportMintFailure(err, about, seq);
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
    this.patch({ state: this.wallet ? 'loading-utxos' : 'idle', ...NO_TX_FAILURE, signing: null });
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
   * "Inscribe another": wipes the form and keeps the wallet. It leaves `feeRate` null: call `setFeeRate` again,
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
      content: null,
      batch: null,
      simulations: [],
      fundingRecommendation: EMPTY_RECOMMENDATION,
      resolvedFundingUtxo: null,
      resolvedFundingStatus: 'scanning', resolvedFundingCause: null, actionInputRefusal: null, assetConsentRequests: [], assetConsentGiven: true, ...landingInfoFields([]),
      droppedSelection: null,
      ...NO_TX_FAILURE,
      successResult: null,
      // An open request goes on, so what it asks for stands, as its state does.
      signing: this.signature.isOpen ? this.snap.signing : null,
      compression: null,
      padding: null,
      parents: null,
      revealWeight: null,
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

  /** What is on the form right now, as an id; computed once per content, because it reads the whole file. */
  private contentIdOf(content: InscribeContent | null, batch: InscribeBatchContent | null): string | null {
    const of = batch ?? content;
    if (of === null) return null;
    if (this.idOfContent?.of !== of) this.idOfContent = { of, id: batch ? inscribeBatchContentId(batch) : inscribeContentId(of as InscribeContent) };
    return this.idOfContent.id;
  }
  private idOfContent: { of: InscribeContent | InscribeBatchContent; id: string } | null = null;

  /** The fields that follow from the page's list of open sends. */
  private openFields(next: InscribePatch): Pick<InscribeSnapshot, 'openInscribes' | 'feeWarning' | 'successResult'> {
    const { content, batch, successResult: shown } = { ...this.snap, ...next };
    const instead = shown && this.deps.openSends.pairInsteadOf(shown.commitTxId);
    const successResult = instead ? { ...shown, ...instead } : shown;
    const id = this.contentIdOf(content, batch);
    return {
      openInscribes: id === null ? [] : this.deps.openSends.openInscribes(id, this.deps.network),
      feeWarning: successResult ? this.deps.openSends.feeWarningOf(successResult.commitTxId) : null,
      successResult,
    };
  }

  /** The page's list changed; often that is nothing for this form, and then nobody is told. */
  private followOpenSends(): void {
    const { openInscribes, feeWarning, successResult } = this.openFields({});
    if (successResult !== this.snap.successResult || feeWarning !== this.snap.feeWarning || openInscribes.join() !== this.snap.openInscribes.join()) this.patch({});
  }

  /** The person confirms the open inscribes they were shown; another one of the same content needs a new confirmation. */
  private assertRepeatConfirmed(repeats: readonly string[], contentId = this.contentIdOf(this.snap.content, this.snap.batch)): void {
    if (contentId === null) return;
    const open = this.deps.openSends.openInscribes(contentId, this.deps.network).filter((id) => !repeats.includes(id));
    if (open.length === 0) return;
    const { warning } = (this.snap.batch?.inscriptions.length ?? 1) > 1 ? REPEAT_INSCRIBE.files : REPEAT_INSCRIBE.file;
    failInscribe('repeat-not-confirmed', `an inscribe of the same content may have been sent and is not in \`repeats\`: ${open.join(', ')}`, warning, { openInscribes: open });
  }

  private wayBackOf(setAside: SetAside, { paymentAddress, ordinalsAddress }: InscribeWalletContext): WayBack {
    return new WayBack(setAside, this.deps.transport.history.storage, { paymentAddress, ordinalsAddress, network: this.deps.network }, coinReaderOf(this.deps));
  }

  /** The entry of a success the wallet history does not have: the list shows it when this flow forgets it. */
  private unsavedSuccess: string | null = null;

  /** The pair is out. This flow shows that; the page's list follows it for `feeWarning` and takes it over when the node loses it. */
  private reportSent(about: InscribeAttempt, { commitTxId, revealTxId, unsavedRevealHex }: InscribeAndBroadcastResult): void {
    const { commitHex, keep } = about;
    const id = this.deps.openSends.add({
      action: 'inscribe', state: 'sent', network: this.deps.network, sendingAddress: about.payer, contentId: about.contentId,
      ...sentTx(commitHex), txid: commitTxId, second: { txid: revealTxId, hex: unsavedRevealHex }, isStored: unsavedRevealHex === null,
      store: keep === null || commitHex === null || unsavedRevealHex === null ? null : () => keep({ commit: { txid: commitTxId, hex: commitHex }, reveal: { txid: revealTxId, hex: unsavedRevealHex } }),
      remaker: about.remaker, wayBack: about.wayBack,
    }, { isShown: false });
    this.unsavedSuccess = unsavedRevealHex === null ? null : id;
  }

  /**
   * An inscribe failed. That is an entry of the page's list unless surely
   * nothing went out. Before the pair is signed or the commit is given to a
   * wallet outside the browser, nothing can have.
   */
  private reportOpen(err: unknown, sentence: string, failureCode: string, about: InscribeAttempt): void {
    const pair = err instanceof InscribeInputError ? err.signedPair : null;
    const { exported, keep } = about;
    if ((pair === null && exported === null) || inscribeSentNothing(err, this.snap.commitHandedOut)) return;
    // What the failure says goes first: an export was kept once, and the browser can have lost it since.
    const kept = err instanceof InscribeInputError ? err.details['kept'] : undefined;
    const isStored = typeof kept === 'boolean' ? kept : exported !== null;
    this.deps.openSends.add({
      action: 'inscribe', state: 'unclear', sentence, failureCode, network: this.deps.network, sendingAddress: about.payer, contentId: about.contentId, isStored,
      store: keep === null || pair === null ? null : () => keep(pair),
      remaker: about.remaker, wayBack: about.wayBack,
      ...(pair !== null
        ? { ...sentTx(pair.commit.hex), txid: pair.commit.txid, second: pair.reveal }
        // The reveal names the commit's id, so only an id that a signature cannot change is ever handed out.
        : { coins: exported?.commitInputs ?? [], txid: exported?.commit.txid ?? null, isTxidFixed: true, second: exported?.reveal ?? null }),
    });
  }

  /** A sat inside the funding coin, with that coin not chosen explicitly. */
  private refuseSatWithoutSelection(): never {
    return failInscribe('sat-utxo-must-be-selected',
      'Select the UTXO that holds the sat to inscribe onto (satOffset counts within it)',
      'Choose the coin that holds the sat you want to inscribe on; the automatic choice would use a different coin.');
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
    const content = this.snap.content;
    const batch = this.snap.batch;
    if (!wallet) {
      await this.computePreConnectEstimate(seq, feeRate, content, batch);
      return;
    }
    if (feeRate && batch && (this.utxos.length > 0 || this.utxosRead)) {
      await this.recomputeBatch(seq, wallet, feeRate, batch, reads);
      return;
    }
    // Content that cannot be inscribed (a malformed gallery id, a missing
    // wasm for compressProperties, ...) is reported once, instead of every
    // funding row turning up "insufficient" without a reason. Compressing
    // happens here too, so the rows price the body that will be inscribed.
    let ready = content;
    if (content) {
      try {
        await this.ensureBrotli(content);
        ready = await this.resolveCompression(content, seq);
        synthesizeEnvelopeFields({ ...ready, ...contentInputs(ready) } as unknown as CreateInscribeTransactionsArgs);
      } catch (err) {
        this.reportRecomputeFailure(seq, err);
        return;
      }
      if (seq !== this.recomputeSeq) return;
    } else if (!batch && this.snap.compression !== null) {
      this.patch({ compression: null });
    }
    if (!wallet || !feeRate || !ready || (this.utxos.length === 0 && !this.utxosRead)) {
      // Read-and-empty is a verdict; missing wallet, rate or content is none.
      const measuredEmpty = this.utxosRead && this.utxos.length === 0;
      this.patch({
        simulations: [],
        fundingRecommendation: measuredEmpty ? INSUFFICIENT_RECOMMENDATION : EMPTY_RECOMMENDATION,
        resolvedFundingUtxo: null,
        resolvedFundingStatus: measuredEmpty ? 'insufficient' : 'scanning',
        // The price is not known yet, so the sentence names no amount.
        insufficientFunds: measuredEmpty && wallet ? insufficientFunds({ action: 'inscribe', candidates: [], requiredSats: null, paymentAddress: wallet.paymentAddress }) : null,
        resolvedFundingCause: null, actionInputRefusal: null, assetConsentRequests: [], assetConsentGiven: true, ...landingInfoFields([]),
        droppedSelection: null,
        revealWeight: null,
        ...this.settle(seq),
      });
      return;
    }
    const paymentPublicKey = hex.decode(wallet.paymentPublicKey);
    // A chosen sat may need a second coin; sourcing it changes the commit's
    // shape, so it happens before anything is priced.
    let leavings: InscribeLeaving[];
    let chosenRareSat: ChosenRareSat | null;
    try {
      ready = await this.resolvePadding(ready, wallet, seq, this.scanFor(seq, reads.scan));
      ({ leavings, chosenRareSat } = await readActionInputs(this.scanFor(seq, reads.scan), reads.catUtxoContent, singleActionInputs(ready)));
    } catch (err) {
      this.reportRecomputeFailure(seq, err);
      return;
    }
    if (seq !== this.recomputeSeq) return;
    const recipient = ready.recipient ?? wallet.ordinalsAddress;
    // The padding coin and the coin holding the chosen sat are spent by this
    // commit, so neither can fund it too.
    const fundingCandidates = withoutActionInputs(this.utxos, [
      ready.paddingUtxo,
      ready.satTarget?.kind === 'in-utxo' ? ready.satTarget.utxo : undefined,
    ]);
    // The funding target is the requirement against a synthetic large-value
    // input (depends on content + fee + input script type, not the coin's
    // value), so coin-selection safety is known before any coin is chosen.
    // The same measurement carries the reveal's weight: metadata, traits or a
    // gallery can take a reveal over Core's standard weight with a body under
    // the cap, and the build refuses that, so the preview refuses it first.
    let probe: SimulateInscribeFeesResult | null;
    try {
      probe = simulateInscribeFees(this.simulationArgs(ready, wallet, recipient, feeRate, prepareInscribeFundingInput({
        utxo: { txid: '0'.repeat(64), vout: 0, value: 100_000_000, status: { confirmed: true } },
        paymentPublicKey,
        paymentAddress: wallet.paymentAddress,
        isSimulation: true,
        network: this.deps.network,
      })));
    } catch {
      probe = null;
    }
    const revealWeight = probe === null ? null : revealWeightVerdict(probe.revealWeight);
    if (revealWeight?.tooHeavy) {
      this.reportTooHeavy(seq, revealWeight);
      return;
    }
    if (this.snap.errorMessage !== null && this.snap.state !== 'error') this.patch(NO_TX_FAILURE);

    const simulations = fundingCandidates.map<InscribeUtxoSimulation>((utxo) => {
      try {
        const fundingInput = prepareInscribeFundingInput({
          utxo,
          paymentPublicKey,
          paymentAddress: wallet.paymentAddress,
          isSimulation: true,
          network: this.deps.network,
        });
        const simulation = simulateInscribeFees(this.simulationArgs(ready, wallet, recipient, feeRate, fundingInput));
        // The UTXO must fund the whole commit (commitOutputValueSats +
        // commitFeeSats); simulateInscribeFees reports the requirement but
        // doesn't reject. Flag unusable rows so the picker greys them out.
        const insufficient = utxo.value < simulation.fundingRequirementSats;
        return {
          utxo,
          simulation,
          insufficient,
          preview: insufficient ? null : previewOf(simulation, ready, walletPromptsFor(ready)),
        };
      } catch (err) {
        return { utxo, simulation: null, insufficient: true, preview: null, ...builderRefusal(err) };
      }
    });

    const target: number | null = probe?.fundingRequirementSats ?? null;

    // One read per coin for this recompute: the pick and its check below.
    const landingPort = readOncePerOutpoint(reads.catUtxoContent);
    let fundingRecommendation: FundingRecommendation<TxnOutput & AnnotatedFundingUtxo>;
    if (target === null) {
      // An empty wallet stays an answer also when the price is not measurable.
      fundingRecommendation = this.utxos.length === 0 ? INSUFFICIENT_RECOMMENDATION : EMPTY_RECOMMENDATION;
    } else {
      try {
        // `target` already reflects the WITH-CHANGE commit fee (simulated
        // against a large synthetic funding input). Adding the change address's
        // OWN dust floor (the same one the commit builder uses, via
        // `getMinimumUtxoSize(paymentAddress)`) gives the change-headroom
        // preferred target: a real coin >= this keeps its commit change above
        // dust, so the realised commit fee-rate lands on the typed rate instead
        // of absorbing a sub-dust leftover into the fee. A hardcoded 546 would be
        // too conservative for a P2WPKH/P2TR payment address (294/330) and would
        // fall back to a dust-cliff coin that over-pays. selectFunding still
        // falls back to a tight coin when none has headroom.
        const preferredTarget = target + changeDustFloor(wallet.paymentAddress);
        fundingRecommendation = await selectFunding<TxnOutput>(
          fundingCandidates,
          target,
          readingPickAhead(this.scanFor(seq, reads.scan), landingPort, this.snap.selectedUtxo),
          preferredTarget,
          resolveFundingTopology(this.deps.fundingTopology, wallet),
          this.snap.selectedUtxo,
        );
      } catch {
        fundingRecommendation = EMPTY_RECOMMENDATION;
      }
    }
    // A coin whose landing sat would need a checkbox or be refused is never
    // recommended while another covers, also beside an explicit pick (as in
    // the core, `recommendAvoidingConfirmation`).
    if (target !== null) {
      fundingRecommendation = await recommendAvoidingConfirmation(
        fundingRecommendation, target, target + changeDustFloor(wallet.paymentAddress), resolveFundingTopology(this.deps.fundingTopology, wallet), landingPort,
        async (coin, port) => {
          try {
            const { landingCovered: covered, landingFates: fates } = this.consentedSingle(await this.withFundingSingle([], ready, coin, port), null, ready, wallet, feeRate, coin);
            return { covered, fates };
          } catch (err) {
            return landingRefusalOf(err);
          }
        },
      );
    }
    if (seq !== this.recomputeSeq) return; // a newer input superseded this run
    // What the button WOULD spend, after the explicit pick is honoured, and the
    // verdict that goes with it. `fundingRecommendation.recommended` answers
    // "what would we choose" and deliberately does not follow an explicit pick,
    // so a consumer gating a CTA on it has to re-decide locally, which is what
    // the asset-safety rule forbids. Same derivation mint.core uses.
    const { pick: resolvedFundingUtxo, droppedSelection } = target === null
      ? { pick: null, droppedSelection: null }
      : describeFundingPick(fundingRecommendation, target, this.snap.selectedUtxo);
    // Status and cause come from the pick's own content
    // (`pickedFundingStatus`). 'asset-notice' is an ENABLED state with a
    // warning, never a block.
    const picked = resolvedFundingUtxo ? pickedFundingStatus(resolvedFundingUtxo) : null;
    const resolvedFundingStatus: InscribeFundingStatus = picked
      ? picked.status
      : unpickedFundingStatus(fundingRecommendation.status);
    const resolvedFundingCause = picked ? picked.pickCause : null;
    let assetConsentRequests: AssetConsentRequest[] = [];
    let landing = landingInfoFields([]);
    let landingCovered: LandingCovered | undefined;
    try {
      const landed = this.consentedSingle(await this.withFundingSingle(leavings, ready, resolvedFundingUtxo, landingPort), chosenRareSat, ready, wallet, feeRate, resolvedFundingUtxo);
      ({ requests: assetConsentRequests, landingCovered } = landed);
      landing = landingInfoFields(landed.landingInfoDetails);
    } catch (err) {
      this.reportRecomputeFailure(seq, err, revealWeight, keptOnRefusal(err, simulations, fundingRecommendation));
      return;
    }
    this.fundingTarget = target;
    const shortfall = resolvedFundingStatus === 'insufficient'
      ? insufficientFunds({ action: 'inscribe', candidates: fundingRecommendation.candidates, requiredSats: target, paymentAddress: wallet.paymentAddress })
      : null;
    this.patch({ simulations, fundingRecommendation, resolvedFundingUtxo: resolvedFundingUtxo ? { ...resolvedFundingUtxo, ...(landingCovered ? { landingCovered } : {}) } : null, resolvedFundingStatus, insufficientFunds: shortfall, resolvedFundingCause, actionInputRefusal: null, assetConsentRequests, assetConsentGiven: true, ...landing, droppedSelection, revealWeight, ...this.settle(seq), ...this.exit.previewWorked() });
  }

  /** The same grid and funding pick as a single inscription, for a batch. */
  private async recomputeBatch(
    seq: number,
    wallet: InscribeWalletContext,
    feeRate: number,
    batch: InscribeBatchContent,
    reads: IndexPorts,
  ): Promise<void> {
    const paymentPublicKey = hex.decode(wallet.paymentPublicKey);
    let ready = batch;
    // Parents named by id still make the reveal spend a wallet coin, so the
    // prompt count follows what resolution produced, not what was passed in.
    const promptsFor = (b: InscribeBatchContent): number =>
      (b.parents?.length ?? b.parentIds?.length ?? 0) > 0 || b.mode === 'satpoints' ? 2 : 1;
    const prompts = promptsFor(batch);
    const simulateFor = (utxo: TxnOutput, noLimit?: boolean): SimulateInscribeFeesResult =>
      simulateBatchInscribeFees({ ...batchArgs(ready, wallet, feeRate, this.deps.network, utxo), ...(noLimit ? { noLimit } : {}) }, {
        fundingInput: prepareInscribeFundingInput({
          utxo, paymentPublicKey, paymentAddress: wallet.paymentAddress,
          isSimulation: true, network: this.deps.network,
        }),
        senderChangeAddress: wallet.paymentAddress,
        ephemeralPubkeyXonly: DUMMY_PUBKEY_XONLY,
        changeDustLimitSats: changeDustFloor(wallet.paymentAddress),
      });

    let probe: SimulateInscribeFeesResult;
    let leavings: InscribeLeaving[];
    let chosenRareSat: ChosenRareSat | null;
    try {
      await this.ensureBatchBrotli(batch);
      ready = await this.resolveBatchCompression(batch, seq);
      ({ ready, leavings, chosenRareSat } = await this.readBatchInputs(ready, wallet, seq, reads));
      // Measured with noLimit so the weight is known even when it is over the
      // limit: the page shows it against the limit either way.
      probe = simulateFor({ txid: '0'.repeat(64), vout: 0, value: 100_000_000, status: { confirmed: true } }, true);
    } catch (err) {
      this.reportRecomputeFailure(seq, err);
      return;
    }
    if (seq !== this.recomputeSeq) return;
    const revealWeight = revealWeightVerdict(probe.revealWeight);
    if (revealWeight.tooHeavy) {
      this.reportTooHeavy(seq, revealWeight);
      return;
    }
    if (this.snap.errorMessage !== null && this.snap.state !== 'error') this.patch(NO_TX_FAILURE);

    // The reveal spends every parent and satpoint coin, so a commit funded by
    // one of them would conflict with its own reveal.
    const fundingCandidates = withoutActionInputs(this.utxos, [
      ...(ready.parents ?? []).map((parent) => parent.utxo),
      ...ready.inscriptions.map((entry) => entry.satpoint),
    ]);
    const simulations = fundingCandidates.map<InscribeUtxoSimulation>((utxo) => {
      try {
        const simulation = simulateFor(utxo);
        const insufficient = utxo.value < simulation.fundingRequirementSats;
        return {
          utxo,
          simulation,
          insufficient,
          preview: insufficient ? null : previewOf(simulation, { tip: ready.tip } as InscribeContent, prompts),
        };
      } catch (err) {
        return { utxo, simulation: null, insufficient: true, preview: null, ...builderRefusal(err) };
      }
    });

    let target: number | null = null;
    try {
      target = simulateFor({ txid: '0'.repeat(64), vout: 0, value: 100_000_000, status: { confirmed: true } })
        .fundingRequirementSats;
    } catch {
      target = null;
    }
    const landingPort = readOncePerOutpoint(reads.catUtxoContent);
    let fundingRecommendation = target === null
      ? (this.utxos.length === 0 ? INSUFFICIENT_RECOMMENDATION : EMPTY_RECOMMENDATION)
      : await selectFunding<TxnOutput>(
        fundingCandidates,
        target,
        readingPickAhead(this.scanFor(seq, reads.scan), landingPort, this.snap.selectedUtxo),
        target + changeDustFloor(wallet.paymentAddress),
        resolveFundingTopology(this.deps.fundingTopology, wallet),
        this.snap.selectedUtxo,
      ).catch(() => EMPTY_RECOMMENDATION);
    if (target !== null) {
      fundingRecommendation = await recommendAvoidingConfirmation(
        fundingRecommendation, target, target + changeDustFloor(wallet.paymentAddress), resolveFundingTopology(this.deps.fundingTopology, wallet), landingPort,
        async (coin, port) => {
          try {
            const { landingCovered: covered, landingFates: fates } = this.consentedBatch(await this.withFundingBatch([], ready, coin, port), null, ready, wallet, feeRate, coin);
            return { covered, fates };
          } catch (err) {
            return landingRefusalOf(err);
          }
        },
      );
    }
    if (seq !== this.recomputeSeq) return;
    // What the button WOULD spend, after the explicit pick is honoured, and the
    // verdict that goes with it. `fundingRecommendation.recommended` answers
    // "what would we choose" and deliberately does not follow an explicit pick,
    // so a consumer gating a CTA on it has to re-decide locally, which is what
    // the asset-safety rule forbids. Same derivation mint.core uses.
    const { pick: resolvedFundingUtxo, droppedSelection } = target === null
      ? { pick: null, droppedSelection: null }
      : describeFundingPick(fundingRecommendation, target, this.snap.selectedUtxo);
    // Status and cause come from the pick's own content
    // (`pickedFundingStatus`). 'asset-notice' is an ENABLED state with a
    // warning, never a block.
    const picked = resolvedFundingUtxo ? pickedFundingStatus(resolvedFundingUtxo) : null;
    const resolvedFundingStatus: InscribeFundingStatus = picked
      ? picked.status
      : unpickedFundingStatus(fundingRecommendation.status);
    const resolvedFundingCause = picked ? picked.pickCause : null;
    let assetConsentRequests: AssetConsentRequest[] = [];
    let landing = landingInfoFields([]);
    let landingCovered: LandingCovered | undefined;
    try {
      const landed = this.consentedBatch(await this.withFundingBatch(leavings, ready, resolvedFundingUtxo, landingPort), chosenRareSat, ready, wallet, feeRate, resolvedFundingUtxo);
      ({ requests: assetConsentRequests, landingCovered } = landed);
      landing = landingInfoFields(landed.landingInfoDetails);
    } catch (err) {
      this.reportRecomputeFailure(seq, err, revealWeight, keptOnRefusal(err, simulations, fundingRecommendation));
      return;
    }
    this.fundingTarget = target;
    const shortfall = resolvedFundingStatus === 'insufficient'
      ? insufficientFunds({ action: 'inscribe', candidates: fundingRecommendation.candidates, requiredSats: target, paymentAddress: wallet.paymentAddress })
      : null;
    this.patch({ simulations, fundingRecommendation, resolvedFundingUtxo: resolvedFundingUtxo ? { ...resolvedFundingUtxo, ...(landingCovered ? { landingCovered } : {}) } : null, resolvedFundingStatus, insufficientFunds: shortfall, resolvedFundingCause, actionInputRefusal: null, assetConsentRequests, assetConsentGiven: true, ...landing, droppedSelection, revealWeight, ...this.settle(seq), ...this.exit.previewWorked() });
  }

  /**
   * A batch with its parents found and every coin it spends read. A parent
   * found by id that is no longer on its coin is looked up once more, since
   * it was found before a block moved it; when ord has not read that block
   * yet, its place is told as not checked.
   */
  private async readBatchInputs(batch: InscribeBatchContent, wallet: InscribeWalletContext, seq: number, { scan, catUtxoContent }: IndexPorts): Promise<ActionInputsRead & { ready: InscribeBatchContent }> {
    const read = async () => {
      const ready = await this.resolveBatchParents(batch, wallet, seq);
      return { ready, ...await readActionInputs(scan, catUtxoContent, batchActionInputs(ready)) };
    };
    const lostParent = (err: unknown) => {
      const refusal = err instanceof InscribeInputError ? actionInputRefusalOf(err) : null;
      return batch.parents === undefined && refusal?.role === 'parent' && refusal.code !== 'outpoint-spent' ? refusal : null;
    };
    try {
      return await read();
    } catch (first) {
      if (lostParent(first) === null) throw first;
      this.resolvedParents = new Map();
      try {
        return await read();
      } catch (second) {
        const lost = lostParent(second);
        throw lost?.code === 'parent-not-found' ? parentUncheckedError(lost.outpoint) : second;
      }
    }
  }

  /**
   * The batch with its `parentIds` resolved to real inputs. Each id is looked
   * up once: a parent does not move while a batch is being priced, and
   * recompute runs on every fee-rate change.
   */
  private async resolveBatchParents(
    batch: InscribeBatchContent,
    wallet: InscribeWalletContext,
    seq: number,
  ): Promise<InscribeBatchContent> {
    const ids = batch.parents === undefined ? batch.parentIds ?? [] : [];
    if (ids.length === 0) {
      if (this.snap.parents !== null) this.patchIfCurrent(seq, { parents: null });
      return batch;
    }
    if (this.deps.ordBaseUrl === undefined) {
      failInscribe('parent-not-found',
        'resolving parentIds needs ordBaseUrl in the orchestrator deps',
        'Parent inscriptions cannot be looked up here.');
    }
    if (wallet.ordinalsPublicKey === undefined) {
      failInscribe('parent-not-owned',
        'resolving parentIds needs the wallet\'s ordinalsPublicKey',
        'Your wallet did not provide the key needed to spend the parent inscription.');
    }
    const known = this.resolvedParents;
    const parents: BatchParent[] = [];
    for (const id of ids) {
      let resolved = known.get(id);
      if (resolved === undefined) {
        resolved = await batchParentFromInscriptionId(id, {
          ordBaseUrl: this.deps.ordBaseUrl,
          ordinalsPublicKey: wallet.ordinalsPublicKey,
          network: this.deps.network,
        });
        known.set(id, resolved);
      }
      parents.push(resolved);
    }
    this.patchIfCurrent(seq, {
      parents: parents.map((p) => ({
        id: p.id,
        address: p.returnAddress,
        value: p.utxo.value,
        outpoint: `${p.utxo.txid}:${p.utxo.vout}`,
      })),
    });
    return { ...batch, parents };
  }

  /** Load the brotli wasm when any entry compresses its properties. */
  private async ensureBatchBrotli(batch: InscribeBatchContent): Promise<void> {
    if (!batch.inscriptions.some(e => e.compressProperties)) return;
    await this.ensureBrotli({ compressProperties: true } as InscribeContent);
  }

  /**
   * The no-wallet preview: `preConnectEstimate` for the held content or batch,
   * through the same compression, envelope synthesis and simulation the
   * connected rows use, with the pre-connect wallet in place of the person's.
   */
  private async computePreConnectEstimate(
    seq: number,
    feeRate: number | null,
    content: InscribeContent | null,
    batch: InscribeBatchContent | null,
  ): Promise<void> {
    const idle = {
      simulations: [], fundingRecommendation: EMPTY_RECOMMENDATION, resolvedFundingUtxo: null,
      resolvedFundingStatus: 'scanning' as const, resolvedFundingCause: null, actionInputRefusal: null, assetConsentRequests: [], assetConsentGiven: true, ...landingInfoFields([]), droppedSelection: null,
    };
    const pre = preConnectWallet(this.deps.network);
    const wallet: InscribeWalletContext = {
      // The wallet type picks only input sequences, which have the same size for every wallet.
      type: KnownOrdinalWalletType.xverse,
      ordinalsAddress: pre.recipientAddress,
      paymentAddress: pre.paymentAddress,
      paymentPublicKey: hex.encode(pre.paymentPublicKey),
    };
    const fundingInput = prepareInscribeFundingInput({
      utxo: pre.fundingUtxo, paymentPublicKey: pre.paymentPublicKey, paymentAddress: pre.paymentAddress,
      isSimulation: true, network: this.deps.network,
    });
    let simulation: SimulateInscribeFeesResult | null = null;
    try {
      if (content) {
        await this.ensureBrotli(content);
        const ready = withoutWalletCoins(await this.resolveCompression(content, seq));
        simulation = simulateInscribeFees(this.simulationArgs(ready, wallet, ready.recipient ?? wallet.ordinalsAddress, feeRate ?? 1, fundingInput));
      } else if (batch) {
        await this.ensureBatchBrotli(batch);
        const ready = await this.resolveBatchCompression(batch, seq);
        const spendsWalletCoins = (ready.parents?.length ?? ready.parentIds?.length ?? 0) > 0 || ready.mode === 'satpoints';
        if (!spendsWalletCoins) {
          simulation = simulateBatchInscribeFees({ ...batchArgs(ready, wallet, feeRate ?? 1, this.deps.network, pre.fundingUtxo), noLimit: true }, {
            fundingInput,
            senderChangeAddress: wallet.paymentAddress,
            ephemeralPubkeyXonly: DUMMY_PUBKEY_XONLY,
            changeDustLimitSats: changeDustFloor(wallet.paymentAddress),
          });
        }
      } else if (this.snap.compression !== null) {
        this.patch({ compression: null });
      }
    } catch (err) {
      this.reportRecomputeFailure(seq, err);
      this.patchIfCurrent(seq, { preConnectEstimate: null });
      return;
    }
    if (seq !== this.recomputeSeq) return;
    const revealWeight = simulation === null ? null : revealWeightVerdict(simulation.revealWeight);
    if (revealWeight?.tooHeavy) {
      this.reportTooHeavy(seq, revealWeight);
      this.patchIfCurrent(seq, { preConnectEstimate: null });
      return;
    }
    if (simulation !== null && this.snap.errorMessage !== null && this.snap.state !== 'error') {
      this.patch(NO_TX_FAILURE);
    }
    // Without a fee rate the content is still checked above (at 1 sat/vB), but
    // there is no price to show.
    const preConnectEstimate: InscribeBeforeConnectEstimate | null = simulation === null || !feeRate
      ? null
      : { isEstimate: true, totalSats: simulation.fundingRequirementSats, simulation };
    this.patch({ ...idle, revealWeight: feeRate ? revealWeight : null, preConnectEstimate, ...this.settle(seq) });
  }

  /**
   * The fee simulation for `content` funded by `fundingInput`: the same
   * envelope fields and options the build will use (title, traits, gallery,
   * parent, metadata, delegate, pointer, postage, sat targeting, commit fee
   * rate), so the preview and the signed transaction agree.
   */
  private simulationArgs(
    content: InscribeContent,
    wallet: InscribeWalletContext,
    recipient: string,
    feeRate: number,
    fundingInput: SimulateInscribeFeesArgs['fundingInput'],
  ): SimulateInscribeFeesArgs {
    const fields = [
      ...synthesizeEnvelopeFields({ ...content, ...contentInputs(content) } as unknown as CreateInscribeTransactionsArgs),
      ...(content.envelopeFields ?? []),
    ];
    return {
      feeRatePerVbyte: feeRate,
      commitFeeRatePerVbyte: content.commitFeeRatePerVbyte,
      postageSats: content.postageSats,
      ...contentInputs(content),
      envelopeFields: fields,
      minimalTagPush: content.minimalTagPush,
      fundingInput,
      senderChangeAddress: wallet.paymentAddress,
      recipientAddress: recipient,
      ephemeralPubkeyXonly: DUMMY_PUBKEY_XONLY,
      tip: content.tip,
      walletType: wallet.type,
      paddingInput: content.paddingUtxo === undefined ? undefined : prepareInscribeFundingInput({
        utxo: content.paddingUtxo,
        paymentPublicKey: hex.decode(wallet.paymentPublicKey),
        paymentAddress: wallet.paymentAddress,
        isSimulation: true,
        network: this.deps.network,
      }),
      network: this.deps.network,
    };
  }

  /**
   * Compress a body exactly as `ord wallet inscribe --compress` does, once per
   * body and content type. The result is the original bytes when compressing
   * did not shrink them, which is ord's own rule.
   */
  private async compressOne(body: Uint8Array, contentType: string | undefined): Promise<OrdCompressedBody> {
    const key = contentType ?? '';
    let byType = this.compressedBodies.get(body);
    const hit = byType?.get(key);
    if (hit !== undefined) return hit;
    if (this.deps.brotliWasm === undefined) {
      failInscribe('brotli-wasm-missing',
        'compressBody needs the brotli wasm: pass brotliWasm in the orchestrator deps',
        'Compressing the file is not available here.');
    }
    const out = await compressLikeOrd(body, contentType, this.deps.brotliWasm);
    if (byType === undefined) {
      byType = new Map();
      this.compressedBodies.set(body, byType);
    }
    byType.set(key, out);
    return out;
  }

  /**
   * The content as it will actually be inscribed: with `compressBody` the
   * compressed bytes and the `content_encoding` that goes with them, so the
   * preview prices the same body the build writes. Also publishes the saving
   * on the snapshot.
   */
  private async resolveCompression(content: InscribeContent, seq: number): Promise<InscribeContent> {
    if (content.compressBody !== true || content.source.kind !== 'file') {
      if (this.snap.compression !== null) this.patchIfCurrent(seq, { compression: null });
      return content;
    }
    const { body, contentType } = content.source;
    const out = await this.compressOne(body, contentType);
    this.patchIfCurrent(seq, { compression: compressionOf([{ original: body.length, out }]) });
    return {
      ...content,
      source: { ...content.source, body: out.body },
      contentEncoding: out.contentEncoding ?? content.contentEncoding,
    };
  }

  /** {@link resolveCompression} per entry; the snapshot carries the totals. */
  private async resolveBatchCompression(batch: InscribeBatchContent, seq: number): Promise<InscribeBatchContent> {
    if (!batch.inscriptions.some(e => e.compressBody === true && e.source.kind === 'file')) {
      if (this.snap.compression !== null) this.patchIfCurrent(seq, { compression: null });
      return batch;
    }
    const saved: Array<{ original: number; out: OrdCompressedBody }> = [];
    const inscriptions = [];
    for (const entry of batch.inscriptions) {
      if (entry.compressBody !== true || entry.source.kind !== 'file') {
        inscriptions.push(entry);
        continue;
      }
      const out = await this.compressOne(entry.source.body, entry.source.contentType);
      saved.push({ original: entry.source.body.length, out });
      inscriptions.push({
        ...entry,
        source: { ...entry.source, body: out.body },
        contentEncoding: out.contentEncoding ?? entry.contentEncoding,
      });
    }
    this.patchIfCurrent(seq, { compression: compressionOf(saved) });
    return { ...batch, inscriptions };
  }

  /**
   * The content as it will be inscribed, with a padding coin when the chosen
   * sat needs one and none was supplied. The coin is spent, so only coins the
   * content scan calls clean are eligible, exactly as the funding pick demands;
   * a coin the scan cannot reach is left alone rather than risked.
   *
   * Throws when the sat needs padding and nothing covers it, so the reason
   * reaches the screen instead of every funding row reading "insufficient".
   */
  private async resolvePadding(content: InscribeContent, wallet: InscribeWalletContext, seq: number, scan: ContentScanPort): Promise<InscribeContent> {
    const target = content.satTarget;
    if (target === undefined) {
      if (this.snap.padding !== null) this.patchIfCurrent(seq, { padding: null });
      return content;
    }
    const paddingAddress = target.kind === 'in-utxo' ? target.utxo.address : wallet.paymentAddress;

    if (content.paddingUtxo !== undefined && !isOwnSpend(`${content.paddingUtxo.txid}:${content.paddingUtxo.vout}`)) {
      const chosen = selectPaddingUtxo([content.paddingUtxo], { satOffset: target.offset, paddingAddress });
      if (chosen.kind === 'not-needed') {
        this.patchIfCurrent(seq, { padding: null });
        failInscribe('padding-not-needed',
          `a padding coin was given for a sat at offset ${target.offset}, which needs none`,
          'This sat does not need a second coin: it sits far enough into its own coin.',
          { satOffset: target.offset });
      }
      if (chosen.kind === 'none-covers') {
        this.patchIfCurrent(seq, { padding: null });
        failInscribe('sat-offset-needs-padding',
          `the given padding coin holds ${content.paddingUtxo.value} sats, short of the ${chosen.shortfallSats} needed`,
          amountSentence`The coin you chose to pad with is too small: it needs to hold at least ${{ sats: chosen.shortfallSats }}.`,
          { shortfallSats: chosen.shortfallSats, satOffset: target.offset });
      }
      this.patchIfCurrent(seq, { padding: { utxo: content.paddingUtxo, shortfallSats: chosen.shortfallSats, automatic: false } });
      return content;
    }

    // Coins this transaction already spends cannot pad it as well.
    const excludeOutpoints = [
      ...(target.kind === 'in-utxo' ? [`${target.utxo.txid}:${target.utxo.vout}`] : []),
      ...(this.snap.selectedUtxo ? [`${this.snap.selectedUtxo.txid}:${this.snap.selectedUtxo.vout}`] : []),
    ];
    const needed = selectPaddingUtxo(this.utxos, { satOffset: target.offset, paddingAddress, excludeOutpoints });
    if (needed.kind === 'not-needed') {
      if (this.snap.padding !== null) this.patchIfCurrent(seq, { padding: null });
      return content;
    }

    const clean = await this.cleanCoins(scan, this.utxos, excludeOutpoints);
    const picked = selectPaddingUtxo(clean, { satOffset: target.offset, paddingAddress, excludeOutpoints });
    if (picked.kind !== 'selected') {
      this.patchIfCurrent(seq, { padding: null });
      failInscribe('no-padding-coin-available',
        `the chosen sat needs a padding input of at least ${needed.shortfallSats} sats and no spendable coin covers it`,
        amountSentence`This sat sits at offset ${formatCount(target.offset)} in its coin, so it needs a second coin of at least ${{ sats: needed.shortfallSats }} to go with it, and none of your coins can be used for that.`,
        { shortfallSats: needed.shortfallSats, satOffset: target.offset });
    }
    this.patchIfCurrent(seq, { padding: { utxo: picked.utxo, shortfallSats: picked.shortfallSats, automatic: true } });
    return { ...content, paddingUtxo: picked.utxo };
  }

  private scanFor(seq: number, scan: ContentScanPort): ContentScanPort {
    return scanWhile(scan, () => seq === this.recomputeSeq);
  }

  /** The coins the content scan calls clean; a coin it cannot reach is not one. */
  private async cleanCoins(scan: ContentScanPort, utxos: ReadonlyArray<TxnOutput>, exclude: ReadonlyArray<string>): Promise<TxnOutput[]> {
    const excluded = new Set(exclude);
    const eligible = utxos.filter((u) => !excluded.has(`${u.txid}:${u.vout}`));
    const unread = eligible.map((u) => `${u.txid}:${u.vout}`).filter((outpoint) => !this.scanVerdicts.has(outpoint));
    const answers = await checkCoins(unread, async (outpoint) => classificationVerdict(await scan.classify(outpoint)) === 'clean');
    unread.forEach((outpoint, i) => {
      const answer = answers[i];
      // A failure says nothing about the coin, so the next recompute asks again.
      if (answer.status === 'fulfilled') this.scanVerdicts.set(outpoint, answer.value);
    });
    return eligible.filter((u) => this.scanVerdicts.get(`${u.txid}:${u.vout}`) === true);
  }

  /** Load the brotli wasm when the content compresses its properties. */
  private async ensureBrotli(content: InscribeContent): Promise<void> {
    if (!content.compressProperties) return;
    if (this.deps.brotliWasm === undefined) {
      failInscribe('brotli-wasm-missing',
        'compressProperties needs the brotli wasm: pass brotliWasm in the orchestrator deps',
        'Compressing the title, traits and gallery is not available here.');
    }
    await loadBrotliWasm(this.deps.brotliWasm);
  }

  /**
   * Patch only while this recompute is still the current one. An older run
   * finishing after a newer one would otherwise publish a result for inputs
   * the user has already changed.
   */
  /**
   * Report a recompute that did not finish.
   *
   * Two kinds of failure reach here and they are not the same thing. An
   * `InscribeInputError` describes something the person can change, so it is
   * shown to them and the flow stays `ready` for them to change it. Anything
   * else is a defect: its text means nothing to a person, and a consumer
   * waiting for `state === 'error'` would otherwise wait forever while the
   * funding panel sat silently empty. So the state goes to `error`, the
   * developer text stays on `errorMessage` for logs and bug reports, and the
   * person gets a sentence they can act on.
   */
  /**
   * A reveal over the relay limit: the builders' own `reveal-too-heavy`
   * refusal, reported before any click, with the measured weight kept for a
   * page that shows it against the limit.
   */
  private reportTooHeavy(seq: number, revealWeight: RevealWeightVerdict): void {
    try {
      assertRevealWithinStandardWeight(revealWeight.revealWeight, undefined);
    } catch (err) {
      this.reportRecomputeFailure(seq, err, revealWeight);
    }
  }

  /**
   * `priced` is set when the refusal comes after the coins were priced (the
   * coin a pick or the recommendation would spend is refused): the rows and
   * the recommendation stay, so a page can offer another coin; only the
   * resolved coin goes.
   */
  private reportRecomputeFailure(
    seq: number,
    err: unknown,
    revealWeight: RevealWeightVerdict | null = null,
    priced: Pick<InscribeSnapshot, 'simulations' | 'fundingRecommendation'> | null = null,
  ): void {
    const fromInput = err instanceof InscribeInputError;
    if (fromInput && actionInputRefusalOf(err)?.role === 'parent') this.resolvedParents = new Map();
    if (seq !== this.recomputeSeq) return;
    this.previewError = err;
    // A refusal of the input says what to change; anything else is a
    // preview that could not be prepared, said as such (`preview-failed`).
    const failure = this.exit.previewFailed({ ...inscribeFailure(err, previewFailure), ...(fromInput ? {} : { state: 'error' as const }) });
    this.patch({
      simulations: priced?.simulations ?? [],
      fundingRecommendation: priced?.fundingRecommendation ?? EMPTY_RECOMMENDATION,
      resolvedFundingUtxo: null,
      resolvedFundingStatus: null,
      resolvedFundingCause: null,
      actionInputRefusal: fromInput ? actionInputRefusalOf(err) : null,
      ...consentStateOf(err),
      droppedSelection: null,
      revealWeight,
      ...this.settle(seq),
      ...failure,
    });
  }

  /* jscpd:ignore-end */

  private patchIfCurrent(seq: number, next: InscribePatch): void {
    if (seq !== this.recomputeSeq) return;
    this.patch(next);
  }

  /**
   * Every write goes through here; the failure fields are written together
   * (`InscribeFailurePatch`), and new `simulations` bring their `candidateFees`.
   */
  private patch(next: InscribePatch): void {
    if (next.successResult === null && this.unsavedSuccess !== null) {
      this.deps.openSends.show(this.unsavedSuccess);
      this.unsavedSuccess = null;
    }
    next = { ...next, ...this.openFields(next) };
    next = withInsufficientFunds(next, payerOf(this.wallet, this.deps.network, this.fundingTarget));
    // A sentence written without parts names no amount; it never keeps the parts of the last one.
    if (next.userMessage !== undefined && next.userMessageParts === undefined) next = { ...next, userMessageParts: next.userMessage === null ? [] : [next.userMessage] };
    // Whether the recommendation may be shown as the best fit follows from it,
    // so it is derived with every write of it.
    if (next.assetConsentRequests) this.consents.asked(next.assetConsentRequests);
    if (next.fundingRecommendation) next = { ...next, recommendedUsable: recommendedUsable(next.fundingRecommendation) };
    const withFees = next.simulations ? { ...next, candidateFees: candidateFeesOf(next.simulations) } : next;
    // The resolved coin's figure follows from the coin and its row, so it is
    // derived with every write of the coin. A coin is written together with
    // the `simulations` it was resolved from; a write without them sets null.
    const withResolved = 'resolvedFundingUtxo' in next
      ? { ...withFees, resolvedAbsorbedSubDustSats: resolvedAbsorbedOf(next.resolvedFundingUtxo ?? null, next.simulations ?? []) }
      : withFees;
    this.store.patch(this.signature.hold(withResolved));
    this.watch.follow(this.snap);
  }
}

/** The resolved coin's preview figure, or null when no coin resolves or its row has no preview. */
function resolvedAbsorbedOf(resolved: { txid: string; vout: number } | null, simulations: InscribeUtxoSimulation[]): number | null {
  if (resolved === null) return null;
  const row = simulations.find((r) => r.utxo.txid === resolved.txid && r.utxo.vout === resolved.vout);
  return row?.preview?.absorbedSubDustSats ?? null;
}

/**
 * How many wallet prompts this content needs. One for the commit today; a
 * reveal that spends parents or chosen-sat coins adds a second, and that
 * shape reaches the orchestrator with batch support.
 */
function walletPromptsFor(_content: InscribeContent): number {
  return 1;
}

/** Which reveal inputs the wallet signs in the second prompt of a batch. */
function revealSignatureKind(batch: InscribeBatchContent): InscribeSigningStep['what'] {
  const hasParents = (batch.parents?.length ?? batch.parentIds?.length ?? 0) > 0;
  const hasSatpoints = batch.mode === 'satpoints';
  if (hasParents && hasSatpoints) return 'parent-and-satpoint-inputs';
  return hasParents ? 'parent-inputs' : 'satpoint-inputs';
}

/** The saving over every body that was compressed. */
function compressionOf(bodies: ReadonlyArray<{ original: number; out: OrdCompressedBody }>): InscribeCompression {
  let originalSize = 0;
  let compressedSize = 0;
  let anyCompressed = false;
  for (const { original, out } of bodies) {
    originalSize += original;
    compressedSize += out.body.length;
    if (out.contentEncoding !== undefined) anyCompressed = true;
  }
  return {
    originalSize,
    compressedSize,
    savedBytes: originalSize - compressedSize,
    contentEncoding: anyCompressed ? 'br' : null,
  };
}

/** The screen-facing figures of one simulated funding coin. */
function previewOf(sim: SimulateInscribeFeesResult, content: InscribeContent, walletPrompts = 1): InscribePreview {
  const postageSats = sim.commitOutputValueSats - sim.revealFeeSats - (content.tip?.value ?? 0);
  return {
    commitVsize: sim.commitVsize,
    commitFeeSats: sim.commitFeeSats,
    revealVsize: sim.revealVsize,
    revealWeight: sim.revealWeight,
    revealFeeSats: sim.revealFeeSats,
    totalFeeSats: sim.totalFeeSats,
    postageSats,
    fundingRequirementSats: sim.fundingRequirementSats,
    totalSpentSats: sim.totalFeeSats + postageSats + (content.tip?.value ?? 0),
    walletPrompts,
    changeSats: sim.commitChangeSats > 0 ? sim.commitChangeSats : null,
    absorbedSubDustSats: sim.commitAbsorbedSubDustSats,
    tipSats: content.tip !== undefined && content.tip.value > 0 ? content.tip.value : null,
    revealBreakdown: sim.revealBreakdown,
  };
}

