/**
 * @test-kind unit
 * Real:   FUNDING_STATUSES, pickedFundingStatus, unpickedFundingStatus
 * Faked:  nothing
 * Proves: every funding answer an action gives is one of FUNDING_STATUSES: every recommendation status
 *         without a pick, and every scanned pick (clean, named assets, unnamed assets, content not checked).
 *         A consumer that renders these five renders everything the SDK sends.
 */
import { describe, expect, it } from '@jest/globals';

import { FUNDING_STATUSES, pickedFundingStatus, unpickedFundingStatus, type FundingStatus } from './select-funding.js';
import type { FundingRecommendationStatus } from '../cat21-fee/funding-safety.js';
import type { UtxoAssetDetail } from './ports.js';

const RECOMMENDATION_STATUSES: Record<FundingRecommendationStatus, true> = { auto: true, 'asset-notice': true, 'expert-required': true, scanning: true, insufficient: true };
const NOTHING: UtxoAssetDetail = { inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false };

describe('every funding answer is one of FUNDING_STATUSES', () => {
  it('the list holds each status once', () => {
    expect(new Set(FUNDING_STATUSES).size).toBe(FUNDING_STATUSES.length);
  });

  it('without a pick, for every recommendation status', () => {
    const out = (Object.keys(RECOMMENDATION_STATUSES) as FundingRecommendationStatus[]).map(unpickedFundingStatus);
    expect(out.filter((s) => !(FUNDING_STATUSES as readonly string[]).includes(s))).toEqual([]);
  });

  it('for every pick a scan answered', () => {
    const picks = [
      { bucket: 'clean' as const },
      { bucket: 'assets' as const, assets: { ...NOTHING, inscriptionIds: ['x'.repeat(64) + 'i0'] } },
      { bucket: 'assets' as const, assets: { ...NOTHING } },
      { bucket: 'failed' as const },
    ];
    const out: FundingStatus[] = picks.map((p) => pickedFundingStatus(p).status);
    expect({ out, outside: out.filter((s) => !(FUNDING_STATUSES as readonly string[]).includes(s)) })
      .toEqual({ out: ['ready', 'asset-notice', 'asset-notice', 'asset-notice'], outside: [] });
  });
});
