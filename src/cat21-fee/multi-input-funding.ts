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

import { UtxoAssetDetail, namesAssets } from '../cat21-core/ports.js';
import { UtxoScanBucket } from '../cat21-mint/utxo-content.types.js';
import {
  AnnotatedFundingUtxo,
  ExpertRequiredCause,
  FundingRecommendationStatus,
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
 *   4. Unnamed-asset coins, then coins whose scan failed, on top of those.
 *      If that covers: `expert-required` on every topology, because a notice
 *      cannot say what is on such a coin.
 *   5. Otherwise `insufficient`.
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

  const clean = largestFirst(candidates.filter((c) => c.bucket === 'clean'));
  const cleanCover = firstCovering([], clean, covers);
  if (cleanCover) {
    return { status: 'auto', inputs: cleanCover, assetInputs: [], cause: null, candidates };
  }

  if (candidates.some((c) => c.bucket === 'unscanned' || c.bucket === 'scanning')) {
    return none('scanning');
  }

  const named = largestFirst(candidates.filter(isNamedAssetCoin));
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

  const unnamed = largestFirst(candidates.filter((c) => c.bucket === 'assets' && !isNamedAssetCoin(c)));
  const failed = largestFirst(candidates.filter((c) => c.bucket === 'failed'));
  const anyCover = firstCovering([...clean, ...named], [...unnamed, ...failed], covers);
  if (anyCover) {
    const assetInputs = anyCover.filter((c) => c.bucket !== 'clean');
    return {
      status: 'expert-required',
      inputs: anyCover,
      assetInputs,
      cause: assetInputs.some((c) => c.bucket === 'failed') ? 'unknown-content' : 'unnamed-assets',
      candidates,
    };
  }

  return none('insufficient');
}
