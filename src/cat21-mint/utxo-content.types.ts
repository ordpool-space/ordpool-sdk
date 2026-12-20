/**
 * Asset-detection types for the mint flow's UTXO scanner. We query
 * BOTH our ord instance (`ord.ordpool.space`, returns regular
 * inscriptions + runes) AND our cat21-ord (`ord.cat21.space`, returns
 * CAT-21 cats) per outpoint, merging the answers into one
 * `UtxoContent`. Rare-sat classification is derived client-side from
 * ord's `sat_ranges` via `sat-rarity.helper.ts`.
 *
 * The detection is content-safety, not fee-math: an inscription at the
 * dust limit (546 sat) reads as "tiny UTXO" to the picker but carries
 * arbitrary off-chain value. On single-address wallets, spending such
 * a UTXO as a mint input sends the asset to the miner as fee. The same
 * risk applies to a UTXO carrying a rare sat.
 */

import type { CatId } from '../cat21-core/cat-id.js';
import type { CatOnOutpoint, RareSatKind, RareSatOnCoin } from '../cat21-core/ports.js';

/**
 * Raw `/output/{outpoint}` shape returned by ord with the JSON API
 * enabled. The subset we read here.
 *
 * `sat_ranges` — array of `[start, end)` tuples of sat numbers this
 *   output holds. Can be enormous for wide / mixed UTXOs (thousands
 *   of tuples, MBs of payload). The scanner gates rare-sat detection
 *   behind a small-UTXO threshold + range-count cap so the naive
 *   "fetch everything, scan all ranges" cost doesn't dominate.
 */
export interface OrdOutputResponse {
  /** The address the output sits at. */
  address?: string;
  /**
   * ord's own "have I processed the block this output is in" flag. `false`
   * means ord answered 200 for an output it has not indexed yet, so its empty
   * `inscriptions` / `runes` / `sat_ranges` are "no answer", not "no assets".
   * Absent on older or captured responses: the classifier then falls back to
   * the sat-range presence check, never reads absence as indexed.
   */
  indexed?: boolean;
  inscriptions?: string[];
  runes?: { [runeName: string]: unknown } | null;
  /** `null` when ord has no UTXO entry for the output (not indexed yet, or spent). */
  sat_ranges?: ReadonlyArray<readonly [number, number]> | null;
  /** True once the output is spent in a block the index has seen. */
  spent?: boolean;
}

/**
 * Same shape from cat21-ord. The fork names the field `cats` because
 * `--index-cat21` indexes only CAT-21 cats. Runes are never indexed by
 * cat21-ord, so the field is always `null` there.
 */
export interface Cat21OrdOutputResponse {
  /** The address the output sits at (ord's `api::Output.address`, null for a non-standard script). */
  address?: string | null;
  /** cat21-ord's keys of the cats on the output (`cat21-ord-cat-key.ts`). */
  cats?: string[];
  /**
   * cat21-ord's own index flag, a SEPARATE process from the full ord that can
   * lag independently after a restart or reindex. `false` means it answered
   * 200 for an output it has not caught up to, so its empty `cats` is "don't
   * know yet", not "no cat here". A cat that just landed on a single-address
   * wallet reads as a clean funding coin and gets spent for fees while this
   * instance is behind, unless the classifier treats `indexed: false` as a
   * failed scan. Absent on older or captured responses: the classifier falls
   * back to the sat-range presence check.
   */
  indexed?: boolean;
  /**
   * cat21-ord runs with `--index-sats`, so its `/output` carries the same
   * `sat_ranges` a full ord does. This is the AUTHORITATIVE source for a
   * cat's sat (cat21-ord is the cat indexer); the full-ord instance can lag
   * on an output it hasn't indexed yet, so the scanner reads the cat's sat
   * from here first.
   */
  /** `null` when ord has no UTXO entry for the output (not indexed yet, or spent). */
  sat_ranges?: ReadonlyArray<readonly [number, number]> | null;
  /** True once the output is spent in a block the index has seen. */
  spent?: boolean;
}

/**
 * Aggregated content found at a single UTXO. Populated only when at
 * least one of the asset arrays is non-empty — clean UTXOs use the
 * `scanned-clean` scan-state variant instead of a `UtxoContent` with
 * empty arrays.
 */
export interface UtxoContent {
  /** "txid:vout" — the outpoint we queried. */
  outpoint: string;
  /** Inscription IDs at this outpoint, in ord's standard `{txid}i{index}` format. */
  inscriptionIds: string[];
  /**
   * Rune name → balance object, exactly as ord's `/output/` endpoint
   * returns it. `null` when the upstream didn't supply a runes field
   * (cat21-ord) or returned `{}` (no runes here).
   */
  runes: { [runeName: string]: unknown } | null;
  /** The CAT-21 cats at this outpoint, by id (mint txid). */
  catIds: CatId[];
  /**
   * The cats in `catIds` order with their cat numbers, read from cat21-ord
   * (`lookupCatNumber`). `number` is null when that lookup
   * failed. Display only: the classification never depends on it.
   */
  cats: CatOnOutpoint[];
  /**
   * The sat every cat at this outpoint sits on, from each cat's cat21-ord
   * record (`sharedCatSat`); null when there are no cats, a cat's sat is not
   * known, or the cats sit on different sats (each `cats[i].sat` says where).
   *
   * A cat can sit anywhere on a coin: its satpoint says where, the output's
   * first sat does not. A sat page is what a UI links to: it shows every cat
   * riding that sat and where it sits now, whereas the mint transaction shows
   * only where a cat started and misleads once it has moved.
   */
  catSat: number | null;
  /**
   * Rarest sat inside the UTXO's `sat_ranges`. `null` when no rare sat was
   * found. A UTXO whose rare-sat check was skipped (more than
   * `RARE_SAT_MAX_RANGES` ranges) never reaches `scanned-with-assets` on that
   * account alone: it is `scan-failed`, unknown content.
   */
  rareSat: { sat: string; block: number; rarity: RareSatKind } | null;
  /** Every rare sat in the UTXO's `sat_ranges` (`UtxoAssetDetail.rareSats`). */
  rareSats: RareSatOnCoin[];
  /** The scan could not check the whole output (`UtxoAssetDetail.incomplete`). */
  incomplete: boolean;
}


/**
 * Skip rare-sat detection when ord returns more than this many
 * `sat_ranges` tuples on a UTXO. Mixed / heavily-recycled UTXOs can
 * carry thousands — parsing them all would dominate the scanner's
 * per-UTXO cost budget. The bandwidth cost of receiving those tuples
 * is already sunk (ord doesn't let us opt out of `sat_ranges`), but
 * we can at least skip the parse.
 *
 * Below the cap: rarity math is O(1) per tuple, so bounded work.
 * Above the cap: `classifyUtxoContent` reports `rarityChecked: false` and
 * the output is not clean; the scanner returns `scan-failed` (unknown content)
 * unless another asset was detected, so the coin is never auto-spent.
 */
export const RARE_SAT_MAX_RANGES = 500;

/**
 * Most rare sats (block starts plus rare palindromes) the scan lists for one UTXO.
 * A work bound, not a rarity statement: above it the UTXO's rare-sat check
 * counts as not done (`rarityChecked: false`), so the coin is never clean.
 */
export const RARE_SAT_MAX_HITS = 1_000;

/**
 * Per-UTXO scan state — drives the bucket-and-badge UI in both
 * frontends.
 *
 * - `not-scanned` — default for UTXOs above the auto-scan threshold.
 *   The picker shows a "Scan anyway" affordance.
 * - `scanning` — request in flight. Picker disables the row until
 *   the result lands.
 * - `scanned-clean` — both ord endpoints returned empty asset arrays.
 *   Picker marks the row safe; this is the auto-pick candidate.
 * - `scanned-with-assets` — at least one asset present. Picker shows
 *   what was found + links + an "Use anyway" override.
 * - `scan-failed` — at least one endpoint errored. Picker treats the
 *   row as "unknown safety" — neither auto-pick candidate nor blocked.
 */
export type UtxoScanState =
  | { kind: 'not-scanned' }
  | { kind: 'scanning' }
  | { kind: 'scanned-clean' }
  | { kind: 'scanned-with-assets'; content: UtxoContent }
  | { kind: 'scan-failed'; message: string };

/**
 * Helper for templates — true iff the state name describes a completed
 * scan (clean, with-assets, or failed). Lets the UI distinguish "we
 * haven't tried" from "we tried and got an answer".
 */
export function isScanComplete(s: UtxoScanState): boolean {
  return s.kind === 'scanned-clean' || s.kind === 'scanned-with-assets' || s.kind === 'scan-failed';
}

/**
 * Picker-display bucket the mint-flow UI bands UTXOs on. Maps 1:1 from
 * UtxoScanState but as a flat name the template can `@switch` on. Both
 * consumers (ordpool /cat21-mint and cat21.space /dashboard/mint) bind
 * the same five values; the SDK owns the type so they can't drift.
 */
export type UtxoScanBucket = 'clean' | 'unscanned' | 'assets' | 'scanning' | 'failed';

/**
 * Map a UtxoScanState to its display bucket. Drives badge labels,
 * row-button copy, and the auto-pick priority order.
 */
export function bucketOf(state: UtxoScanState): UtxoScanBucket {
  switch (state.kind) {
    case 'not-scanned': return 'unscanned';
    case 'scanning': return 'scanning';
    case 'scanned-clean': return 'clean';
    case 'scanned-with-assets': return 'assets';
    case 'scan-failed': return 'failed';
  }
}

/**
 * Names of every rune balance present on a scanned UTXO. `null` runes
 * (cat21-ord) or empty object short-circuits to an empty array. Used
 * by the asset-found UI to render one link per rune.
 */
export function runeNamesFromContent(content: UtxoContent): string[] {
  return content.runes ? Object.keys(content.runes) : [];
}

/**
 * UTXOs at or below this value on a single-address wallet are flagged
 * as potentially holding an ordinal-bound asset (inscription, rune,
 * rare sat, CAT-21 cat). 10k sat is the de-facto industry cut-off:
 * most ordinal-bearing UTXOs are 546 sat (the dust limit) or slightly
 * above; almost none exceed 10k. Content-safety heuristics, not fee
 * math.
 */
export const SMALL_UTXO_WARNING_THRESHOLD_SAT = 10_000;

