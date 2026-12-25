/**
 * The funding decision for a spend that takes SEVERAL inputs (a plain BTC send
 * whose wallet does its own multi-input coin selection), under the same rule
 * `recommendFunding` applies to a single funding coin: never spend an asset by
 * accident, name what a notice is about, and block where nothing can be named.
 *
 * The SDK does not size the transaction here. The caller passes `covers`, its
 * own check of whether a selection pays the amount plus that selection's fee,
 * so the decision stays correct for whatever script types and fee model the
 * caller's builder uses.
 */

import { dedupeUtxosByOutpoint } from '../cat21-core/dedupe-utxos.js';
import { UtxoAssetDetail, carriesManyAssets, namesAssets } from '../cat21-core/ports.js';
import { UtxoScanBucket } from '../cat21-mint/utxo-content.types.js';
import {
  AnnotatedFundingUtxo,
  ExpertRequiredCause,
  FundingRecommendationStatus,
  isRefusedForDetails,
  WalletAddressTopology,
} from './funding-safety.js';

export interface MultiInputFundingRecommendation<T extends AnnotatedFundingUtxo = AnnotatedFundingUtxo> {
  /** Same meaning as `FundingRecommendation.status`, for the whole selection. */
  status: FundingRecommendationStatus;
  /**
   * The inputs to spend, in the order they were added: clean coins first,
   * then the asset coins needed on top. Empty for `scanning` and
   * `insufficient`.
   */
  inputs: T[];
  /** The inputs that are not clean, so a notice or warning can name each one. */
  assetInputs: T[];
  /**
   * Why the selection is not simply spendable. `null` for `auto`, `scanning`
   * and `insufficient`. When several kinds of coin are in the selection, the
   * cause is the least known one present: `unknown-content` over
   * `unnamed-assets` over `named-assets`.
   */
  cause: ExpertRequiredCause | null;
  /** The full annotated candidate list, for the picker. */
  candidates: ReadonlyArray<T>;
}

/** Largest value first, ties by outpoint, so the selection is deterministic. */
function largestFirst<T extends AnnotatedFundingUtxo>(coins: ReadonlyArray<T>): T[] {
  return [...coins].sort((a, b) =>
    b.value - a.value || a.txid.localeCompare(b.txid) || a.vout - b.vout,
  );
}

function isNamedAssetCoin(c: { bucket: UtxoScanBucket; assets?: UtxoAssetDetail }): boolean {
  return c.bucket === 'assets' && namesAssets(c.assets);
}

/**
 * Add `extra` to `base` one coin at a time and return the shortest selection
 * that `covers` accepts, or null when even all of them do not.
 */
function firstCovering<T>(base: T[], extra: T[], covers: (selected: ReadonlyArray<T>) => boolean): T[] | null {
  const selected = [...base];
  if (selected.length > 0 && covers(selected)) return selected;
  for (const coin of extra) {
    selected.push(coin);
    if (covers(selected)) return selected;
  }
  return null;
}

/**
 * Decide which coins fund a multi-input spend.
 *
 *   1. Clean coins, largest first. If they cover: `auto`.
 *   2. If they do not and a coin is still `unscanned` or `scanning`:
 *      `scanning`, because that coin may be clean.
 *   3. Named-asset coins on top of all clean coins, largest first. If that
 *      covers: `asset-notice` on a separate-payment-address wallet,
 *      `expert-required` (cause `named-assets`) on a one-address wallet.
 *   4. Otherwise every non-clean coin (named, unnamed, failed) on top of all
 *      clean coins, largest first, so the selection spends as few non-clean
 *      coins as it can. If that covers: `expert-required` on every topology,
 *      because at least one coin in it carries something a notice cannot
 *      name.
 *   5. Otherwise `insufficient`.
 *
 * Steps 3 and 4 spend every clean coin before the first non-clean one, and
 * the non-clean coins largest first, which takes the fewest of them when
 * `covers` is a sum against a target.
 *
 * Duplicate outpoints (electrs can list one twice) count once. Two copies
 * that disagree on what the scan found throw: the caller's annotation is
 * inconsistent, and neither copy can be trusted.
 *
 * `covers` receives growing prefixes and must answer for the selection as a
 * whole, its fee included. Omitting `topology` gives the blocking answer.
 */
export function recommendMultiInputFunding<T extends AnnotatedFundingUtxo>(
  candidates: ReadonlyArray<T>,
  covers: (selected: ReadonlyArray<T>) => boolean,
  topology: WalletAddressTopology = 'one-address-for-everything',
): MultiInputFundingRecommendation<T> {
  const none = (status: FundingRecommendationStatus): MultiInputFundingRecommendation<T> => ({
    status, inputs: [], assetInputs: [], cause: null, candidates,
  });
  const unique = dedupeUtxosByOutpoint(candidates);
  const kept = new Map(unique.map((u) => [`${u.txid}:${u.vout}`, u]));
  for (const c of candidates) {
    const first = kept.get(`${c.txid}:${c.vout}`);
    if (first && (first.bucket !== c.bucket || namesAssets(first.assets) !== namesAssets(c.assets))) {
      throw new Error(`recommendMultiInputFunding: ${c.txid}:${c.vout} is listed twice with different scan answers`);
    }
  }

  const paying = unique.filter((c) => !isRefusedForDetails(c));
  const clean = largestFirst(paying.filter((c) => c.bucket === 'clean'));
  const cleanCover = firstCovering([], clean, covers);
  if (cleanCover) {
    return { status: 'auto', inputs: cleanCover, assetInputs: [], cause: null, candidates };
  }

  if (paying.some((c) => c.bucket === 'unscanned' || c.bucket === 'scanning')) {
    return none('scanning');
  }

  const isMany = (c: T) => c.bucket === 'assets' && carriesManyAssets(c.assets);
  const named = largestFirst(paying.filter((c) => isNamedAssetCoin(c) && !isMany(c)));
  const namedCover = firstCovering(clean, named, covers);
  if (namedCover) {
    return {
      status: topology === 'separate-payment-address' ? 'asset-notice' : 'expert-required',
      inputs: namedCover,
      assetInputs: namedCover.filter((c) => c.bucket !== 'clean'),
      cause: 'named-assets',
      candidates,
    };
  }

  // A coin with many assets joins only when every other coin together falls short.
  const nonClean = largestFirst(paying.filter((c) => (c.bucket === 'assets' || c.bucket === 'failed') && !isMany(c)));
  const anyCover = firstCovering(clean, nonClean, covers)
    ?? firstCovering([...clean, ...nonClean], largestFirst(paying.filter(isMany)), covers);
  if (anyCover) {
    const assetInputs = anyCover.filter((c) => c.bucket !== 'clean');
    return {
      status: 'expert-required',
      inputs: anyCover,
      assetInputs,
      // A selection of named coins alone would have been found in step 3, so
      // this one holds a coin with many assets, an unnamed, a partly checked
      // or a failed one.
      cause: assetInputs.some((c) => c.bucket === 'failed' || c.assets?.incomplete) ? 'unknown-content'
        : assetInputs.some(isMany) ? 'many-assets' : 'unnamed-assets',
      candidates,
    };
  }

  return none('insufficient');
}
