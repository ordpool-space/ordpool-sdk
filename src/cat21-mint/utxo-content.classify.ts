/**
 * Pure classification of one outpoint's ordinals content, shared by the
 * stateful `UtxoContentScanner` (cached) and the watch-only probe
 * (`classifyOutpoint` / `makeWatchOnlyProbe`). Both fetch the same two ord
 * responses (via `fetch`) through different
 * HTTP layers, then hand them here so the "is this UTXO spendable" decision
 * has ONE implementation and cannot drift between the consumers.
 *
 * A UTXO is `clean` (safe to spend as funding) only when ord has INDEXED it
 * and it carries no inscription, no rune, no CAT-21 cat, and no rare sat.
 * Anything else is ordinals content a watch-only user could burn if it were
 * spent for fees.
 *
 * It checks exactly four asset classes: cats, inscriptions, runes and rare
 * sats. Every other UTXO-bound protocol (Alkanes, Atomicals and ARC-20 among
 * them) and ord's charms are not checked, by the maintainer's decision.
 *
 * The indexed half matters as much as the content half: ord answers 200 with
 * empty fields both for an output it has not indexed and for one that is
 * genuinely empty, so a classifier that only looks at content reports an
 * unindexed output as safe to spend.
 */

import type { CatId } from '../cat21-core/cat-id.js';
import { catIdOfCat21OrdKey } from '../cat21-ord/cat21-ord-cat-key.js';
import type { RareSatKind, RareSatOnCoin } from '../cat21-core/ports.js';
import { assertAddressOnScanNetwork, ContentScanSetting, rarePalindromesOn } from './content-scan-setting.js';
import { palindromeSatSteps } from './sat-palindrome.js';
import { findRareSatInRanges, locateSat, rareSatSteps, SatRarity } from './sat-rarity.helper.js';
import { runInSlices, Steps } from './time-slices.js';
import {
  Cat21OrdOutputResponse,
  OrdOutputResponse,
  RARE_SAT_MAX_HITS,
  RARE_SAT_MAX_RANGES,
} from './utxo-content.types.js';

export interface UtxoContentClassification {
  /** No inscription, rune, cat, or rare sat: safe to spend as funding. */
  clean: boolean;
  /** True when either index reports the output spent (a block it has seen). */
  spent: boolean;
  /**
   * Whether BOTH indexes have actually INDEXED this output: the full ord
   * (inscriptions, runes, rare sats) and cat21-ord (cats). Each answers 200
   * with empty fields for an output whose block it has not finished indexing,
   * byte-identical to its answer for an output that genuinely carries nothing.
   * The two lag independently, so either one being behind makes the content
   * unknown. Absence of data is not absence of assets, and reading it as
   * `clean` spends the coin.
   */
  indexed: boolean;
  /**
   * Whether the rare-sat check actually ran over this output's sat ranges.
   * It is skipped above `RARE_SAT_MAX_RANGES` ranges or `RARE_SAT_MAX_HITS`
   * hits, and a skipped check is an unknown rarity, never a common one, so
   * such an output is not `clean`.
   */
  rarityChecked: boolean;
  /**
   * Whether both answers named the output's address, so the network check
   * (`assertAddressOnScanNetwork`) ran on each. An answer without an address
   * (ord gives none for a non-standard script) cannot be checked against the
   * scan's network, so such an output is not `clean`. Wallet coins always
   * sit at an address.
   */
  networkChecked: boolean;
  inscriptionIds: string[];
  runes: { [runeName: string]: unknown } | null;
  /** The cats on the output, by id (mint txid). */
  catIds: CatId[];
  /** The rarest sat in `rareSats`, the first of equals; null when it is empty. */
  rareSat: { sat: string; block: number; rarity: RareSatKind } | null;
  /** Every rare sat on the output (block starts, and rare palindromes where `contentScan` counts them), in coin order. Empty when not checked. */
  rareSats: RareSatOnCoin[];
}

/**
 * Merge the full-ord response (inscriptions + runes + sat_ranges) and the
 * cat21-ord response (cats) into one classification. No I/O. Rejects
 * when cat21-ord lists something that is not a cat key, so an answer the
 * SDK does not expect never reads as fewer cats.
 *
 * The rare-sat check runs in short slices (`runInSlices`), so a coin of
 * thousands of ranges does not hold up the page. The promise resolves with the
 * finished check only: aborting `signal` rejects, so a check that was stopped
 * leaves the coin unread, never clean.
 */
export async function classifyUtxoContent(
  ord: OrdOutputResponse,
  cat21Ord: Cat21OrdOutputResponse,
  contentScan: ContentScanSetting,
  signal?: AbortSignal,
): Promise<UtxoContentClassification> {
  const inscriptionIds = ord.inscriptions ?? [];
  const runes = ord.runes && Object.keys(ord.runes).length > 0 ? ord.runes : null;
  const catIds = (cat21Ord.cats ?? []).map(catIdOfCat21OrdKey);
  const palindromes = rarePalindromesOn(contentScan);
  // The chain says which network it is: an output's address is on exactly
  // one. A scan configured for another network fails here, before its
  // setting decides anything.
  for (const address of [ord.address, cat21Ord.address]) {
    if (typeof address === 'string') assertAddressOnScanNetwork(contentScan, address, 'classifyUtxoContent');
  }
  const rareSats = await detectRareSats(ord.sat_ranges, palindromes, signal);
  const rareSat = rareSats === null ? null : headlineRareSat(rareSats);

  // Two SEPARATE indexes answer this question, and a coin is only safe to
  // spend once BOTH have caught up to the output. The full ord knows
  // inscriptions, runes and rare sats; cat21-ord knows cats. Either can lag
  // behind the other after a restart or reindex, and a lagging index answers
  // 200 with empty fields that are byte-identical to a genuinely empty output.
  // So `indexed` fails CLOSED per instance: an instance counts as indexed only
  // when it did not explicitly say `indexed: false` AND it returned sat ranges
  // (every output a `--index-sats` ord has processed carries ranges; empty
  // ranges mean "not caught up" or "running without --index-sats", never "no
  // assets"). Reading a lagging cat21-ord's empty `cats` as clean is how a
  // freshly-confirmed cat on a single-address wallet gets spent for fees.
  // ord sends `inscriptions: null` without an inscription index and
  // `runes: null` without a rune index (`api::Output`, both `Option`), so a
  // missing list is "this ord cannot say", never "nothing here".
  const ordIndexed = ord.indexed !== false && (ord.sat_ranges?.length ?? 0) > 0
    && Array.isArray(ord.inscriptions) && ord.runes != null;
  // A cat21-ord answer without a `cats` list says nothing about cats: cat21-ord
  // always sends the key when its inscription index is on (`cats` is the
  // serde-renamed `inscriptions`), so a missing list is not "no cats".
  const cat21Indexed = cat21Ord.indexed !== false && (cat21Ord.sat_ranges?.length ?? 0) > 0
    && Array.isArray(cat21Ord.cats);
  const indexed = ordIndexed && cat21Indexed;

  const rarityChecked = (ord.sat_ranges?.length ?? 0) <= RARE_SAT_MAX_RANGES && rareSats !== null;

  const networkChecked = typeof ord.address === 'string' && typeof cat21Ord.address === 'string';

  const clean = indexed && rarityChecked && networkChecked
    && inscriptionIds.length === 0 && !runes && catIds.length === 0 && (rareSats ?? []).length === 0;

  // An output spent in a block either index has seen is never clean.
  const spent = ord.spent === true || cat21Ord.spent === true;

  return { clean: clean && !spent, indexed, rarityChecked, networkChecked, inscriptionIds, runes, catIds, rareSat, rareSats: rareSats ?? [], spent };
}

/**
 * Every rare sat in ord's `sat_ranges`: each block start (ord's rarity) and,
 * when `rarePalindromes`, each rare palindrome sat, in coin order. Null when the check
 * does not run: more than `RARE_SAT_MAX_RANGES` ranges or more than
 * `RARE_SAT_MAX_HITS` hits. Empty when there are no ranges.
 */
export function detectRareSats(
  ranges: ReadonlyArray<readonly [number, number]> | null | undefined,
  rarePalindromes: boolean,
  signal?: AbortSignal,
): Promise<RareSatOnCoin[] | null> {
  return runInSlices(rareSatsOnCoinSteps(ranges ?? [], rarePalindromes), signal);
}

function* rareSatsOnCoinSteps(
  ranges: ReadonlyArray<readonly [number, number]>,
  rarePalindromes: boolean,
): Steps<RareSatOnCoin[] | null> {
  if (ranges.length > RARE_SAT_MAX_RANGES) return null;
  const blockStarts = yield* rareSatSteps(ranges, RARE_SAT_MAX_HITS);
  if (blockStarts === null) return null;
  const palindromes = rarePalindromes ? yield* palindromeSatSteps(ranges, RARE_SAT_MAX_HITS - blockStarts.length) : [];
  if (palindromes === null) return null;
  return [
    ...blockStarts.map((h): RareSatOnCoin => ({ sat: h.sat.toString(), offset: h.offset, block: h.block, kind: h.rarity })),
    ...palindromes.map((h): RareSatOnCoin => ({ sat: h.sat.toString(), offset: h.offset, block: locateSat(h.sat).block, kind: h.kind })),
  ].sort((a, b) => a.offset - b.offset);
}

/**
 * Order for the single-line headline: block starts by ord's rarity, then the
 * palindrome forms. A display order only; no gate reads it.
 */
const HEADLINE_RANK: Record<RareSatKind, number> = {
  'mythic': 10, 'legendary': 9, 'epic': 8, 'rare': 7, 'uncommon': 6,
  'palindrome-1d': 5, 'perfect-palinception': 4, 'paliblock': 3, 'palindrome-2d': 2, 'palindrome-3d': 1,
};

/** The one rare sat a single-line consumer shows: the highest ranked, the first of equals. */
function headlineRareSat(rareSats: ReadonlyArray<RareSatOnCoin>): { sat: string; block: number; rarity: RareSatKind } | null {
  const best = rareSats.reduce<RareSatOnCoin | null>(
    (top, r) => (top === null || HEADLINE_RANK[r.kind] > HEADLINE_RANK[top.kind] ? r : top),
    null,
  );
  return best ? { sat: best.sat, block: best.block, rarity: best.kind } : null;
}

/**
 * First sat of the first range: the sat at offset 0 of the output. Returns
 * null when ord supplied no ranges (an output it has not indexed). Where a
 * cat sits comes from its own satpoint (`catSatIn`), not from this.
 */
export function firstSat(
  ranges: ReadonlyArray<readonly [number, number]> | null | undefined,
): number | null {
  const first = ranges?.[0]?.[0];
  return typeof first === 'number' ? first : null;
}

/**
 * Turn ord's `sat_ranges` into a rare-sat finding if one exists. Skips the
 * scan when the range count exceeds `RARE_SAT_MAX_RANGES`, because
 * pathological UTXOs with thousands of ranges would dominate the per-UTXO cost
 * budget. A skipped scan returns null too, so callers deciding spendability
 * read `rarityChecked` from `classifyUtxoContent`, not this null.
 */
export function detectRareSat(
  ranges: ReadonlyArray<readonly [number, number]> | null | undefined,
): { sat: string; block: number; rarity: SatRarity } | null {
  if (!ranges || ranges.length === 0 || ranges.length > RARE_SAT_MAX_RANGES) return null;
  const bigints = ranges.map(([start, end]) => [BigInt(start), BigInt(end)] as [bigint, bigint]);
  const hit = findRareSatInRanges(bigints);
  if (!hit) return null;
  return { sat: hit.sat.toString(), block: hit.block, rarity: hit.rarity };
}

/**
 * True when the scan found what it names but could not check the whole
 * output: an index has not caught up with it, or the rare-sat check did not
 * run (`UtxoAssetDetail.incomplete`).
 */
export function partialScan(c: Pick<UtxoContentClassification, 'indexed' | 'rarityChecked' | 'networkChecked'>): boolean {
  return !c.indexed || !c.rarityChecked || !c.networkChecked;
}

/** What one classification means for a spend, the rule every content scan applies. */
export type ScanOutcome =
  | { kind: 'clean' }
  | { kind: 'unknown'; message: string }
  | { kind: 'assets'; incomplete: boolean };

/**
 * The one rule from a classification to a scan answer, shared by
 * `UtxoContentScanner` and `contentScanVerdictOf` so they cannot drift:
 *
 *   - `clean`: indexed, rarity checked, nothing found.
 *   - `unknown`: nothing found, yet not clean. ord answers 200 with empty
 *     fields both for an output it has not indexed and for one that is empty,
 *     and a skipped rare-sat check is an unknown rarity, so "nothing found"
 *     here is no answer, never "no assets".
 *   - `assets`: something was found. A positive find stands even when an
 *     index lags, because cat21-ord reports cats on its own; `incomplete` says
 *     the rest of the output was not checked.
 */
export function scanOutcome(c: UtxoContentClassification, outpoint: string): ScanOutcome {
  // `clean` alone is not trusted: a classification built elsewhere could
  // say clean for an output an index has not read. Every check must agree.
  if (c.clean && !partialScan(c)) return { kind: 'clean' };
  const foundSomething = c.inscriptionIds.length > 0 || c.runes !== null || c.catIds.length > 0 || c.rareSat !== null;
  if (!foundSomething) {
    return {
      kind: 'unknown',
      message: !c.indexed
        ? `ord has not indexed ${outpoint} yet, so its content is unknown`
        : !c.networkChecked
          ? `the indexes gave no address for ${outpoint}, so its network cannot be checked and its content is unknown`
          : `${outpoint} carries more sat ranges or rare sats than the rare-sat check covers, so its rarity is unknown`,
    };
  }
  return { kind: 'assets', incomplete: partialScan(c) };
}
