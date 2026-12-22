/**
 * @test-kind unit
 * Real:   the UtxoAssetDetail and UtxoContent types
 * Faked:  nothing
 * Proves: `cats` and `catSat` are required on both shapes, so a scan port or a mapping that drops the cat numbers
 *         fails to compile instead of silently showing no number (cat21-wallet's classifyOutpointVerdict did, while
 *         the fields were optional); `rareSats` is required the same way; and a detail whose only finding is in
 *         `rareSats` names an asset
 */
import { describe, expect, it } from '@jest/globals';

import { namesAssets, UtxoAssetDetail } from './ports.js';
import { UtxoContent } from '../cat21-mint/utxo-content.types.js';

describe('the cat fields are required', () => {
  it('a UtxoAssetDetail without cats or catSat does not compile', () => {
    // @ts-expect-error cats is required
    const withoutCats: UtxoAssetDetail = { inscriptionIds: [], runeNames: [], catIds: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false};
    // @ts-expect-error catSat is required
    const withoutCatSat: UtxoAssetDetail = { inscriptionIds: [], runeNames: [], catIds: [], cats: [], rareSat: null, rareSats: [], moreRareSats: false, incomplete: false};

    expect([withoutCats.catIds, withoutCatSat.cats]).toEqual([[], []]);
  });

  it('a UtxoContent without cats does not compile', () => {
    // @ts-expect-error cats is required
    const content: UtxoContent = { outpoint: 'a:0', inscriptionIds: [], runes: null, catIds: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false};

    expect(content.catIds).toEqual([]);
  });
});

describe('rareSats', () => {
  const full: UtxoAssetDetail = {
    inscriptionIds: [], runeNames: [], catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false, runeBalances: null,
  };

  it('a UtxoAssetDetail without rareSats does not compile', () => {
    const { rareSats: _dropped, ...rest } = full;
    // @ts-expect-error rareSats is required
    const withoutRareSats: UtxoAssetDetail = rest;
    expect(withoutRareSats.catIds).toEqual([]);
  });

  it('a detail whose only finding is in rareSats names an asset', () => {
    expect(namesAssets(full)).toBe(false);
    expect(namesAssets({ ...full, rareSats: [{ sat: '5000000000', offset: 0, block: 1, kind: 'uncommon' }] })).toBe(true);
  });
});
