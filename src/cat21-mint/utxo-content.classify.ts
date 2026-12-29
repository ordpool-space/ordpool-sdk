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
import { normalizeInscriptionId } from '../cat21-core/inscription-id.js';
import { catIdOfCat21OrdKey } from '../cat21-ord/cat21-ord-cat-key.js';
import type { RareSatKind, RareSatOnCoin } from '../cat21-core/ports.js';
import { assertAddressOnScanNetwork, ContentScanSetting, rarePalindromesOn } from './content-scan-setting.js';
import { palindromeSatSteps } from './sat-palindrome.js';
import { findRareSatInRanges, locateSat, rareSatSteps, SatRarity } from './sat-rarity.helper.js';
import { runInSlices, Steps } from './time-slices.js';
import {
  Cat21OrdOutputResponse,
  OrdOutputResponse,
  RARE_SAT_MAX_LISTED,
} from './utxo-content.types.js';

export interface UtxoContentClassification {
  /** No inscription, rune, cat, or rare sat, and not `spent`: safe to spend as funding. */
  clean: boolean;
  /**
   * True when either index reports the output spent, in a block or by a pending
   * transaction: ord asks Core with the mempool included (`gettxout`). While
   * the spender is pending the content is still there to read; once it is in a
   * block the index has dropped the output's sat ranges.
   */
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
   * Whether the rare-sat check had this output's sat ranges to read. It reads
   * every one of them, however many there are, so only an answer without
   * ranges leaves the rarity unknown, never common: such an output is not
   * `clean`.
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
  /**
   * Whether ord has read the output and keeps an index of runes, so that
   * `runes: null` means there are none. An ord that is behind answers with an
   * empty list too. Absent: not known.
   */
  runesChecked?: boolean;
  /** The cats on the output, by id (mint txid). */
  catIds: CatId[];
  /** The rarest sat in `rareSats`, the first of equals; null when it is empty. */
  rareSat: { sat: string; block: number; rarity: RareSatKind } | null;
  /**
   * The rare sats on the output (block starts, and rare palindromes where
   * `contentScan` counts them), in coin order: all of them, or the first
   * `RARE_SAT_MAX_LISTED` when `moreRareSats`.
   */
  rareSats: RareSatOnCoin[];
  /** The output carries more rare sats than `rareSats` lists. */
  moreRareSats: boolean;
  /** The output's value in sats, when both indexes name the same one; null or absent otherwise. */
  valueSats?: number | null;
}

/**
 * Merge the full-ord response (inscriptions + runes + sat_ranges) and the
 * cat21-ord response (cats) into one classification. No I/O. Rejects
 * when an ord lists something that is not a cat key, an inscription id or a
 * rune name, so an answer the SDK does not expect never reads as fewer assets,
 * and no sentence that names an asset carries any other text.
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
  const inscriptionIds = (ord.inscriptions ?? []).map((id) => normalizeInscriptionId(id));
  const runes = ord.runes && Object.keys(ord.runes).length > 0 ? ord.runes : null;
  for (const name of Object.keys(runes ?? {})) assertRuneName(name);
  const catIds = (cat21Ord.cats ?? []).map(catIdOfCat21OrdKey);
  const palindromes = rarePalindromesOn(contentScan);
  // The chain says which network it is: an output's address is on exactly
  // one. A scan configured for another network fails here, before its
  // setting decides anything.
  for (const address of [ord.address, cat21Ord.address]) {
    if (typeof address === 'string') assertAddressOnScanNetwork(contentScan, address, 'classifyUtxoContent');
  }
  const { rareSats, more: moreRareSats } = await detectRareSats(ord.sat_ranges, palindromes, signal);
  const rareSat = headlineRareSat(rareSats);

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
  const runesChecked = ord.indexed !== false && (ord.sat_ranges?.length ?? 0) > 0 && ord.runes != null;
  const ordIndexed = runesChecked && Array.isArray(ord.inscriptions);
  // A cat21-ord answer without a `cats` list says nothing about cats: cat21-ord
  // always sends the key when its inscription index is on (`cats` is the
  // serde-renamed `inscriptions`), so a missing list is not "no cats".
  const cat21Indexed = cat21Ord.indexed !== false && (cat21Ord.sat_ranges?.length ?? 0) > 0
    && Array.isArray(cat21Ord.cats);
  const indexed = ordIndexed && cat21Indexed;

  const rarityChecked = (ord.sat_ranges?.length ?? 0) > 0;

  const networkChecked = typeof ord.address === 'string' && typeof cat21Ord.address === 'string';

  const clean = indexed && rarityChecked && networkChecked
    && inscriptionIds.length === 0 && !runes && catIds.length === 0 && rareSats.length === 0;

  // An output either index calls spent is never clean. An input of a
  // transaction that is being replaced has its own check (`classifyReplacedInput`).
  const spent = ord.spent === true || cat21Ord.spent === true;

  return { clean: clean && !spent, indexed, rarityChecked, networkChecked, inscriptionIds, runes, runesChecked, catIds, rareSat, rareSats, moreRareSats, spent, valueSats: sameValue(ord.value, cat21Ord.value) };
}

/** A value both indexes name alike, or null. */
function sameValue(a: unknown, b: unknown): number | null {
  return typeof a === 'number' && Number.isSafeInteger(a) && a >= 0 && a === b ? a : null;
}

/**
 * The rare sats in ord's `sat_ranges`: each block start (ord's rarity) and,
 * when `rarePalindromes`, each rare palindrome sat, in coin order. Every range
 * is read. A coin with more than `RARE_SAT_MAX_LISTED` rare sats gives the
 * first ones and `more: true`: it is known to carry them, never unchecked.
 */
export function detectRareSats(
  ranges: ReadonlyArray<readonly [number, number]> | null | undefined,
  rarePalindromes: boolean,
  signal?: AbortSignal,
): Promise<{ rareSats: RareSatOnCoin[]; more: boolean }> {
  return runInSlices(rareSatsOnCoinSteps(ranges ?? [], rarePalindromes), signal);
}

function* rareSatsOnCoinSteps(
  ranges: ReadonlyArray<readonly [number, number]>,
  rarePalindromes: boolean,
): Steps<{ rareSats: RareSatOnCoin[]; more: boolean }> {
  // One sat past the list's end in each search says whether there are more,
  // and makes the first RARE_SAT_MAX_LISTED of both together exact.
  const blockStarts = yield* rareSatSteps(ranges, RARE_SAT_MAX_LISTED + 1);
  const palindromes = rarePalindromes ? yield* palindromeSatSteps(ranges, RARE_SAT_MAX_LISTED + 1) : [];
  const found = [
    ...blockStarts.map((h) => ({ sat: h.sat, offset: h.offset, kind: h.rarity as RareSatKind })),
    ...palindromes,
  ].sort((a, b) => a.offset - b.offset);
  // A sat that is rare in several ways has one entry per kind and counts once.
  const offsets = [...new Set(found.map((h) => h.offset))];
  const more = offsets.length > RARE_SAT_MAX_LISTED;
  const listed = more ? found.filter((h) => h.offset < offsets[RARE_SAT_MAX_LISTED]) : found;
  return {
    rareSats: listed.map((h): RareSatOnCoin => ({ sat: h.sat.toString(), offset: h.offset, block: locateSat(h.sat).block, kind: h.kind })),
    more,
  };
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

/** The rarest block start in ord's `sat_ranges`, null when there is none or ord gave no ranges. */
export function detectRareSat(
  ranges: ReadonlyArray<readonly [number, number]> | null | undefined,
): { sat: string; block: number; rarity: SatRarity } | null {
  if (!ranges || ranges.length === 0) return null;
  const bigints = ranges.map(([start, end]) => [BigInt(start), BigInt(end)] as [bigint, bigint]);
  const hit = findRareSatInRanges(bigints);
  if (!hit) return null;
  return { sat: hit.sat.toString(), block: hit.block, rarity: hit.rarity };
}

/**
 * True when the scan found what it names but could not check the whole
 * output: an index has not caught up with it, or an answer lacked what a
 * check reads (`UtxoAssetDetail.incomplete`).
 */
export function partialScan(c: Pick<UtxoContentClassification, 'indexed' | 'rarityChecked' | 'networkChecked'>): boolean {
  return !c.indexed || !c.rarityChecked || !c.networkChecked;
}

/**
 * A rune's name as ord writes it (`Display for SpacedRune`): 1 to 28 letters,
 * the name of the largest u128, with at most one spacer between two of them.
 */
const SPACED_RUNE = /^[A-Z](?:•?[A-Z]){0,27}$/;

function assertRuneName(name: string): void {
  if (!SPACED_RUNE.test(name)) throw new TypeError(`ord answered ${JSON.stringify(name)}, not a rune name`);
}

/** Whether the scan found anything on the output, however much of it was checked. */
export function foundOnCoin(c: Pick<UtxoContentClassification, 'inscriptionIds' | 'runes' | 'catIds' | 'rareSat'>): boolean {
  return c.inscriptionIds.length > 0 || c.runes !== null || c.catIds.length > 0 || c.rareSat !== null;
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
 *   - `unknown`: nothing found, yet not clean: the output is already spent, or
 *     its content could not be read. ord answers 200 with empty fields both
 *     for an output it has not indexed and for one that is empty, so "nothing
 *     found" here is no answer, never "no assets".
 *   - `assets`: something was found. A positive find stands even when an
 *     index lags, because cat21-ord reports cats on its own; `incomplete` says
 *     the rest of the output was not checked.
 */
export function scanOutcome(c: UtxoContentClassification, outpoint: string): ScanOutcome {
  // `clean` alone is not trusted: a classification built elsewhere could
  // say clean for an output an index has not read. Every check must agree.
  if (c.clean && !partialScan(c)) return { kind: 'clean' };
  if (!foundOnCoin(c)) {
    return {
      kind: 'unknown',
      message: c.spent
        ? `${outpoint} is already spent, by a pending transaction or in a block`
        : !c.indexed
          ? `ord has not indexed ${outpoint} yet, so its content is unknown`
          : !c.networkChecked
            ? `the indexes gave no address for ${outpoint}, so its network cannot be checked and its content is unknown`
            : `ord gave no sat ranges for ${outpoint}, so its rare sats are unknown`,
    };
  }
  return { kind: 'assets', incomplete: partialScan(c) };
}
