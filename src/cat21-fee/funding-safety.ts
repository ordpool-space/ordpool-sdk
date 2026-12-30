/**
 * Safe-by-default funding selection — the shared brain behind the coin-selection
 * UX vision for EVERY cat action (mint, transfer, bid, inscribe):
 *
 *   1. Comfortable AUTOMATIC selection by default — the user shouldn't see a
 *      coin picker to inscribe or transfer.
 *   2. But never auto-spend a valuable UTXO (one carrying an inscription, rune,
 *      cat, or rare sat). If only valuable UTXOs can pay, drop to EXPERT MODE
 *      and ask.
 *   3. Expert mode carries a RECOMMENDATION (the best-fit coin) but lets the
 *      user pick a different one.
 *
 * This is pure: it takes candidates already annotated with their content
 * `bucket` (from `UtxoContentScanner` / `classifyOutpoint`) and returns what to
 * do. The orchestrators run the scan, then call this. The "by value"
 * pick is ord's best-fit `selectCardinalUtxo`, so an auto-selected clean coin
 * stays byte-aligned with ord.
 */

import type { SentenceCount, ToldSentence } from '../cat21-core/asset-names.js';
import { UtxoScanBucket } from '../cat21-mint/utxo-content.types.js';
import { carriesManyAssets, namesAssets, UtxoAssetDetail } from '../cat21-core/ports.js';
import { FundingUtxo } from './coin-selection.helper.js';
import { selectCardinalUtxo } from './ord-coin-select.js';

/** A funding UTXO annotated with its content classification. */
export interface AnnotatedFundingUtxo extends FundingUtxo {
  /**
   * Content bucket from the scanner: `clean` = safe to spend, `assets` =
   * carries an inscription / rune / cat / rare sat (spending burns it),
   * `unscanned` / `scanning` = not known yet, `failed` = scan errored
   * (content unknown, treat as unsafe to auto-spend).
   */
  bucket: UtxoScanBucket;
  /**
   * What the scan found, when the port reported it. Present so a caller can
   * NAME the assets rather than say "this coin carries assets" — a person
   * cannot consent to a loss they cannot see, and an agent deciding on an API
   * is making that same decision without a screen.
   *
   * A `bucket: 'assets'` coin counts as NAMED only when `namesAssets(assets)`
   * holds (a non-empty `inscriptionIds`, `runeNames` or `catIds`, or a non-null
   * `rareSat`). Without that it is an UNNAMED-asset coin: the scan says
   * something is there and cannot say what, so it is never behind a notice.
   */
  assets?: UtxoAssetDetail;
  /**
   * What the landing check found on this coin's landing sat (the sat a new
   * inscription or cat would go onto), for a coin it read in this call:
   * null when nothing there needs a word, a refusal when spending it would
   * need a checkbox (`confirm`) or is refused outright (`hard`). Absent for
   * a coin the check did not read: no claim either way. A coin refused for
   * its details (`isRefusedForDetails`) carries that refusal instead.
   */
  landingRefusal?: LandingRefusal | null;
  /**
   * On the coin the action spends: the inscriptions and cats on its landing
   * sat that stay the wallet's own and are told as information
   * (`landingInfo`). The funding notice leaves them out (`fundingNoticeView`).
   */
  landingCovered?: LandingCovered;
  /**
   * Where each asset on this coin would go, for a coin the landing check
   * followed through the build it would be spent in. Absent when it did not:
   * no claim. `fundingNoticeView` reads it while the person still has to
   * choose a coin.
   */
  landingFates?: LandingFates;
}

/** The code of a coin whose landing check itself failed; its message is technical, not a sentence for a person. */
export const LANDING_CHECK_FAILED = 'landing-check-failed';

/** The code of a legacy coin that is not what the transaction it comes from says. */
export const COIN_DETAILS_DIFFER_CODE = 'coin-details-differ';

/** The code of a legacy coin whose transaction could not be read, so nothing is known about its details. */
export const COIN_DETAILS_UNREAD_CODE = 'coin-details-unread';

/** Whether a coin's details do not hold or could not be read (`readPayingCoins`). Such a coin is listed and never pays, whoever picks it. */
export function isRefusedForDetails(coin: { landingRefusal?: LandingRefusal | null }): boolean {
  const code = coin.landingRefusal?.code;
  return code === COIN_DETAILS_DIFFER_CODE || code === COIN_DETAILS_UNREAD_CODE;
}

/** Why the landing check refuses a coin: its code and sentence, and whether a checkbox lifts it. */
export interface LandingRefusal {
  code: string;
  userMessage: string;
  /** The assets behind every count in `userMessage`. */
  userMessageCounts: SentenceCount[];
  kind: 'hard' | 'confirm';
  /**
   * Set when what has to be confirmed counts assets without their whole list
   * ("more than 1 000 rare sats"). `sentence` names what the coin carries and
   * that it leaves, without saying to confirm it; null when the request names
   * nothing that leaves. On a coin read only in part it does not mention the
   * part that was not read.
   */
  openCount?: { sentence: ToldSentence | null };
}

/** Assets by id, per kind: the inscription and cat ids, the sat numbers, the rune names. */
export interface AssetIds {
  inscriptionIds: string[];
  catIds: string[];
  rareSats: string[];
  runeNames: string[];
}

/** What stays the wallet's own and what leaves it, in the build a coin would be spent in. An asset in neither was not followed, and neither were rare sats beyond the scan's list. */
export interface LandingFates {
  stays: AssetIds;
  /** To somebody else's address, or to the miners. */
  leaves: AssetIds;
}

/** The assets on a coin's landing sat that stay the wallet's own (`AnnotatedFundingUtxo.landingCovered`). */
export interface LandingCovered {
  inscriptionIds: string[];
  catIds: string[];
  /** Rare sats on the landing sat, by sat number. */
  rareSats: string[];
  /** Runes a statement names because they leave the wallet, by name. */
  runeNames: string[];
}

/**
 * What the caller should do about funding:
 *   - `auto`             — a CLEAN UTXO covers the spend; `recommended` is
 *                          auto-selected. No coin picker needed (the default).
 *   - `asset-notice`     — no clean UTXO covers, but a coin whose scan FOUND
 *                          and NAMED assets (bucket `assets`, `namesAssets`)
 *                          does, AND the wallet keeps a separate payment
 *                          address. Show a NOTICE naming what the coin carries
 *                          and PROCEED; do not block. Expert mode stays
 *                          available but is optional.
 *   - `expert-required`  — BLOCK until the user enters expert mode and
 *                          overrides. Four causes, told apart by
 *                          `expertRequiredCause(rec)`:
 *                          `named-assets`: the same situation as `asset-notice`
 *                          on a wallet that uses ONE address for everything,
 *                          where assets and spending money share a lane.
 *                          `many-assets`: the only covering coin carries
 *                          more of one kind than anyone reads by name
 *                          (`carriesManyAssets`), on ANY topology.
 *                          `unnamed-assets`: the covering coins carry assets
 *                          the scan did not name (a bare `has-assets`
 *                          verdict, or a detail that names nothing), on ANY
 *                          topology. There is nothing for a notice to say.
 *                          `unknown-content`: every covering coin that is not
 *                          clean has UNKNOWN content (its scan failed), on ANY
 *                          topology, and the warning says so.
 *   - `scanning`         — a covering candidate hasn't finished scanning; wait
 *                          for the scan, then re-evaluate. `recommended` null.
 *   - `insufficient`     — nothing covers the spend. `recommended` null.
 *
 * For a coin with NAMED assets, `asset-notice` and `expert-required` describe
 * the SAME coin risk; they differ only in how hard the UI stands in the way,
 * because the two wallet topologies make an accidental spend differently likely
 * and differently visible. A coin whose assets are UNNAMED, or whose content is
 * UNKNOWN, is never behind a notice: a notice that cannot say what is on the
 * coin does not inform anyone, so it cannot be the thing that enables the
 * spend.
 */
export type FundingRecommendationStatus =
  | 'auto'
  | 'asset-notice'
  | 'expert-required'
  | 'scanning'
  | 'insufficient';

/**
 * How the connected wallet lays out its addresses.
 *
 * Derive it, never hardcode a wallet list: a wallet uses one address for
 * everything exactly when `walletInfo.paymentAddress ===
 * walletInfo.ordinalsAddress`. A name list rots silently the first time a
 * wallet changes its model, and the dangerous direction is a wallet that
 * COLLAPSES to one address while a stale list still calls it separate.
 */
export type WalletAddressTopology = 'separate-payment-address' | 'one-address-for-everything';

/**
 * True when this wallet keeps everything on one address, so its funding coins
 * and its assets share a lane.
 */
export function isOneAddressWallet(wallet: { paymentAddress: string; ordinalsAddress: string }): boolean {
  return wallet.paymentAddress === wallet.ordinalsAddress;
}

export interface FundingRecommendation<T extends AnnotatedFundingUtxo = AnnotatedFundingUtxo> {
  status: FundingRecommendationStatus;
  /** The coin to use (best-fit). Null for `scanning` / `insufficient`. */
  recommended: T | null;
  /** The full annotated candidate list, for the expert-mode picker. */
  candidates: ReadonlyArray<T>;
}

/**
 * What a STATEFUL caller (an orchestrator, a reactive service) was told about
 * its wallet's layout.
 *
 * `'derive'` means "work it out from the wallet context you already hold".
 * Offered because the alternative, making every consumer compute and pass the
 * value, is a thing each of them can forget, and forgetting is invisible: the
 * flow silently over-blocks and the notice simply never appears.
 *
 * Omitting the setting still blocks, but that is a guard against a caller who
 * FORGOT, not a policy about agents. An agent is treated exactly like a person:
 * both are entitled to the same answer and the same facts, one on a screen and
 * one on an API. So an agent passes `'derive'` too, and what makes its decision
 * safe is that the recommendation NAMES what it found (see `assets` on
 * `AnnotatedFundingUtxo`), not that the answer was withheld from it.
 */
export type FundingTopologySetting = WalletAddressTopology | 'derive';

/**
 * Resolve a caller's setting against the wallet it holds. `undefined` in,
 * `undefined` out, which `recommendFunding` reads as the blocking branch.
 */
export function resolveFundingTopology(
  setting: FundingTopologySetting | undefined,
  wallet: { paymentAddress: string; ordinalsAddress: string },
): WalletAddressTopology | undefined {
  if (setting === undefined) {
    return undefined;
  }
  if (setting === 'derive') {
    return isOneAddressWallet(wallet) ? 'one-address-for-everything' : 'separate-payment-address';
  }
  return setting;
}

/**
 * Decide funding for a spend of `targetSpendSats`, safely and automatically.
 *
 * Auto-selects the best-fit CLEAN covering UTXO (ord's `select_cardinal_utxo`
 * restricted to clean candidates). When no clean coin covers, a valuable UTXO
 * is never auto-spent: the answer is `asset-notice` or `expert-required` (see
 * `FundingRecommendationStatus`). Returns `scanning` while a covering
 * candidate's scan is unfinished, and `insufficient` when nothing covers.
 *
 * Among dirty covering coins the recommendation is the best-fit coin from the
 * first non-empty tier, in this order:
 *   1. NAMED assets (bucket `assets`, `namesAssets(assets)`), because only that
 *      coin can carry a notice saying what it holds;
 *   2. UNNAMED assets (bucket `assets`, nothing named);
 *   3. scan `failed` (content unknown);
 *   4. MANY assets (`carriesManyAssets`), the last coin to point at.
 * Only a tier-1 coin on a separate-payment-address wallet yields
 * `asset-notice`; tiers 2 to 4 are `expert-required` on every topology.
 * `expertRequiredCause(rec)` is the fact a person's warning and an agent's
 * decision both read.
 *
 * Same result shape for every action, so mint / transfer / bid / inscribe —
 * and every consumer (cat21.space, cat21-wallet, bots) — get identical
 * safe-auto + expert-with-recommendation behaviour.
 */
export function recommendFunding<T extends AnnotatedFundingUtxo>(
  candidates: ReadonlyArray<T>,
  targetSpendSats: number,
  preferredSpendSats?: number,
  topology: WalletAddressTopology = 'one-address-for-everything',
): FundingRecommendation<T> {
  const largeEnough = candidates.filter((c) => c.value >= targetSpendSats);
  if (largeEnough.length === 0) {
    return { status: 'insufficient', recommended: null, candidates };
  }

  const annotatedFor = (u: FundingUtxo): T =>
    largeEnough.find((c) => c.txid === u.txid && c.vout === u.vout)!;

  // A coin refused for its details pays in no case. It is only pointed at, as
  // the reason, when no other coin covers.
  const covering = largeEnough.filter((c) => !isRefusedForDetails(c));
  if (covering.length === 0) {
    return { status: 'expert-required', recommended: annotatedFor(selectCardinalUtxo(largeEnough, targetSpendSats, false)!), candidates };
  }

  // 1. A clean UTXO covers → auto-select the best-fit clean one. The default.
  //    When a `preferredSpendSats` is given (the WITH-CHANGE + dust HEADROOM
  //    target, above the no-change feasibility `targetSpendSats`), bias toward a
  //    clean coin that clears it: such a coin leaves enough over the miner fee
  //    to emit an above-dust change output, so the realised fee-rate lands on
  //    the requested rate. A coin that only clears feasibility sits in the
  //    dust-cliff band (leftover-over-fee is sub-dust), so the builder absorbs
  //    that leftover into the fee — a 7-13% over-pay. Fall back to the best-fit
  //    coin over feasibility when NONE has headroom, so a wallet of only tight
  //    coins still spends (bounded, sub-dust over-pay), never a false
  //    `insufficient`.
  const cleanCovering = covering.filter((c) => c.bucket === 'clean');
  if (cleanCovering.length > 0) {
    const headroomTarget =
      preferredSpendSats !== undefined && preferredSpendSats > targetSpendSats
        ? preferredSpendSats
        : undefined;
    const headroomCoins =
      headroomTarget !== undefined ? cleanCovering.filter((c) => c.value >= headroomTarget) : [];
    const best =
      headroomTarget !== undefined && headroomCoins.length > 0
        ? selectCardinalUtxo(headroomCoins, headroomTarget, false)!
        : selectCardinalUtxo(cleanCovering, targetSpendSats, false)!;
    return { status: 'auto', recommended: annotatedFor(best), candidates };
  }

  // 2. No clean cover yet, but a covering candidate is still unscanned/scanning
  //    → the answer isn't final; wait for the scan.
  if (covering.some((c) => c.bucket === 'unscanned' || c.bucket === 'scanning')) {
    return { status: 'scanning', recommended: null, candidates };
  }

  // 3. Every covering candidate is scanned and either carries assets or its
  //    scan failed (content unknown). Never auto-spend those.
  //
  //    The recommendation is the best-fit within the first non-empty tier:
  //    NAMED assets, then UNNAMED assets, then failed. A notice must name what
  //    the coin carries, and an unnamed or failed coin has nothing to name, so
  //    it can never be the coin a notice waves through. Picking by value
  //    across the tiers would make the outcome depend on which coin happens to
  //    fit tighter, not on what the user can be told. An unnamed coin ranks
  //    above a failed one because a scan did answer for it: it is known to
  //    carry something, where a failed coin is not known at all.
  //
  //    How hard to stand in the way of a NAMED-asset coin depends on the
  //    wallet's address layout: on a separate-payment-address wallet a dirty
  //    funding coin is unusual and the user is assumed to know what a funding
  //    address is for, so inform and step aside; on a one-address wallet the
  //    assets and the spending money share a lane, so an accidental spend is
  //    likelier and less visible and a notice they can walk past is not enough.
  //    An unnamed-asset or unknown-content coin blocks on every topology.
  //
  //    Default topology is the blocking branch, so a caller that has not yet
  //    threaded its topology over-blocks rather than under-blocks.
  //
  //    The change-headroom bias above is deliberately NOT applied here: the pick
  //    is best-fit against FEASIBILITY, so it is the smallest coin that covers
  //    even when a larger one would clear `preferredSpendSats` and avoid the
  //    dust-fold. In a pool where every covering coin carries something,
  //    spending the least is worth more than avoiding a sub-dust over-pay, and
  //    biasing toward the bigger coin could burn the more valuable asset.
  //    Consequence a surface must RENDER rather than hide: the recommended row
  //    can carry an over-pay flag at the same time as the recommendation.
  //
  //    Within the named tier a coin carrying an inscription or a cat is the
  //    last choice: an inscribe or a mint puts its new inscription or cat onto
  //    the funding coin's first sat, which would make it a reinscription, and
  //    those assets are the ones a person least wants to spend. The scan does
  //    not say where on the coin they sit, so any inscription or cat counts.
  //
  //    A coin with many assets comes after everything else, a failed scan
  //    included: that one may turn out plain on the next check, this one is
  //    known to hold a collection.
  const few = covering.filter((c) => !isManyAssetsCoin(c));
  const namedAssets = few.filter((c) => isNamedAssetCoin(c));
  const unnamedAssets = few.filter((c) => c.bucket === 'assets' && !isNamedAssetCoin(c));
  const namedWithoutInscriptionOrCat = namedAssets.filter((c) => (c.assets?.inscriptionIds.length ?? 0) + (c.assets?.catIds.length ?? 0) === 0);
  const pool =
    namedWithoutInscriptionOrCat.length > 0 ? namedWithoutInscriptionOrCat
      : namedAssets.length > 0 ? namedAssets
        : unnamedAssets.length > 0 ? unnamedAssets
          : few.length > 0 ? few : covering;
  const pick = selectCardinalUtxo(pool, targetSpendSats, false);
  if (!pick) throw new Error('recommendFunding: no covering coin selected from a non-empty covering pool');
  const recommended = annotatedFor(pick);
  const status: FundingRecommendationStatus =
    isNamedAssetCoin(recommended) && !isManyAssetsCoin(recommended) && topology === 'separate-payment-address'
      ? 'asset-notice'
      : 'expert-required';
  return { status, recommended, candidates };
}

/** A coin whose scan found assets AND named at least one of them. */
function isNamedAssetCoin(c: { bucket: UtxoScanBucket; assets?: UtxoAssetDetail }): boolean {
  return c.bucket === 'assets' && namesAssets(c.assets);
}

/** A coin whose scan found more of one kind than anyone reads by name. */
function isManyAssetsCoin(c: { bucket: UtxoScanBucket; assets?: UtxoAssetDetail }): boolean {
  return c.bucket === 'assets' && carriesManyAssets(c.assets);
}

/**
 * The label a page shows next to the recommended coin, decided here so no
 * page phrases it: `'Recommended'` only for a clean coin the SDK picks on its
 * own (`auto`); `'Best fit'` for a coin with assets it recommends behind a
 * notice (`asset-notice`) or as the smallest covering coin when the person
 * has to choose (`expert-required`). A coin with assets is never
 * "recommended": that word reads as an endorsement of spending it. Null when
 * there is no recommended coin, it carries many assets, or the landing check
 * refuses it outright.
 */
export function recommendationLabel(rec: {
  status: FundingRecommendationStatus;
  recommended: unknown | null;
}): 'Recommended' | 'Best fit' | null {
  if (rec.recommended === null) return null;
  // A coin with many assets is only pointed at as the cause, never as a fit.
  const coin = rec.recommended as { assets?: UtxoAssetDetail; landingRefusal?: LandingRefusal | null };
  if (carriesManyAssets(coin.assets)) return null;
  // Neither is a coin the landing check refuses outright: no pick spends it.
  if (coin.landingRefusal?.kind === 'hard') return null;
  if (rec.status === 'auto') return 'Recommended';
  if (rec.status === 'asset-notice' || rec.status === 'expert-required') return 'Best fit';
  return null;
}

/**
 * Why a recommendation's coin is not simply spendable, read off the
 * recommended coin:
 *   - `named-assets`: it carries assets the scan named; this blocks only on
 *     a one-address wallet (elsewhere it is `asset-notice`).
 *   - `many-assets`: it carries more of one kind than anyone reads by name;
 *     this blocks on every wallet.
 *   - `unnamed-assets`: the scan says it carries assets but names none.
 *   - `unknown-content`: its scan failed, so nothing is known about it.
 * `null` when there is no recommended coin, or it is clean.
 *
 * A surface picks its warning copy from this, the same fact the agent message
 * is built from, instead of re-deriving it from the bucket and the detail.
 */
export type ExpertRequiredCause = 'named-assets' | 'many-assets' | 'unnamed-assets' | 'unknown-content';

export function expertRequiredCause(rec: {
  recommended: { bucket: UtxoScanBucket; assets?: UtxoAssetDetail } | null;
}): ExpertRequiredCause | null {
  const r = rec.recommended;
  if (!r) {
    return null;
  }
  if (r.bucket === 'failed') {
    return 'unknown-content';
  }
  if (r.bucket !== 'assets') {
    return null;
  }
  if (r.assets?.incomplete) {
    return 'unknown-content';
  }
  if (carriesManyAssets(r.assets)) {
    return 'many-assets';
  }
  return namesAssets(r.assets) ? 'named-assets' : 'unnamed-assets';
}

/**
 * The message of the `FundingBlockedError` a flow throws when it stops on
 * `expert-required` with no explicit pick. It names the cause the
 * recommendation carries (`expertRequiredCause`), so a caller reading only the
 * message (a log, a toast) learns the same fact a warning shows: the covering
 * coin's content is unknown, it carries assets the scan could not name, or it
 * carries named assets. The error's typed fields carry the same fact plus the
 * coin; a program branches on those, not on this text.
 * Every text starts with `Select a funding UTXO`, which consumers match on.
 */
export function expertRequiredMessage(rec: {
  recommended: { bucket: UtxoScanBucket; assets?: UtxoAssetDetail } | null;
}): string {
  switch (expertRequiredCause(rec)) {
    case 'unknown-content':
      return 'Select a funding UTXO (what the covering coins hold could not be checked)';
    case 'unnamed-assets':
      return 'Select a funding UTXO (the covering coins carry assets the scan could not name)';
    case 'many-assets':
      return 'Select a funding UTXO (the only covering coins carry a large number of assets)';
    default:
      return 'Select a funding UTXO (the available coins carry assets)';
  }
}

/**
 * Re-key a recommendation onto a richer source type by outpoint. The core
 * flows return `FundingRecommendation<CoreFundingUtxo & AnnotatedFundingUtxo>`;
 * a consumer that holds fuller UTXO objects (e.g. `TxnOutput` with confirmation
 * status) uses this to lift the recommendation back into its own type — the
 * scan annotation is preserved, the source object supplies its extra fields.
 * Candidates with no matching outpoint in `source` are dropped.
 */
export function liftRecommendationByOutpoint<
  S extends AnnotatedFundingUtxo,
  T extends { txid: string; vout: number },
>(
  rec: FundingRecommendation<S>,
  source: readonly T[],
): FundingRecommendation<T & AnnotatedFundingUtxo> {
  const byOutpoint = new Map(source.map((u) => [`${u.txid}:${u.vout}`, u] as const));
  const lift = (c: S): (T & AnnotatedFundingUtxo) | null => {
    const u = byOutpoint.get(`${c.txid}:${c.vout}`);
    return u ? ({ ...c, ...u } as T & AnnotatedFundingUtxo) : null;
  };
  return {
    status: rec.status,
    recommended: rec.recommended ? lift(rec.recommended) : null,
    candidates: rec.candidates.map(lift).filter((x): x is T & AnnotatedFundingUtxo => x !== null),
  };
}

/**
 * The "no answer yet" recommendation: `scanning`, never `insufficient` (that is
 * a measured verdict). Shared by every orchestrator's initial snapshot.
 */
export function emptyRecommendation<T extends AnnotatedFundingUtxo = AnnotatedFundingUtxo>(): FundingRecommendation<T> {
  return { status: 'scanning', recommended: null, candidates: [] };
}

/** The funding set was READ and holds nothing that can cover the action. */
export function insufficientRecommendation<T extends AnnotatedFundingUtxo = AnnotatedFundingUtxo>(): FundingRecommendation<T> {
  return { status: 'insufficient', recommended: null, candidates: [] };
}
