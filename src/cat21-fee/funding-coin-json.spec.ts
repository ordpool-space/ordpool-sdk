/**
 * @test-kind unit
 * Real:   toFundingCoinJson
 * Faked:  nothing
 * Proves: the plain-JSON form of a funding coin keeps every rare sat, as a
 *         copy, so an error or a postMessage names the same sats the notice did
 */
import { describe, expect, it } from '@jest/globals';

import { toFundingCoinJson } from './funding-coin-json.js';

describe('toFundingCoinJson', () => {
  it('copies every rare sat', () => {
    const rareSats = [
      { sat: '5000000000', offset: 2, block: 1, kind: 'uncommon' as const },
      { sat: '10000000000', offset: 5_000_000_002, block: 2, kind: 'uncommon' as const },
    ];
    const json = toFundingCoinJson({
      txid: 'a'.repeat(64), vout: 0, value: 10_000, bucket: 'assets',
      assets: { inscriptionIds: [], runeNames: [], catIds: [], cats: [], catSat: null, rareSat: { sat: '5000000000', block: 1, rarity: 'uncommon' }, rareSats, moreRareSats: true, incomplete: false, runeBalances: null },
    });
    expect(json.assets?.rareSats).toEqual(rareSats);
    expect(json.assets?.moreRareSats).toBe(true);
    expect(json.assets?.rareSats[0]).not.toBe(rareSats[0]);
  });
});
