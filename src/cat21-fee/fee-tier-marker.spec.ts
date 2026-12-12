/**
 * @test-kind unit
 * Real:   matchFeeTiers, feeTierMarkerPosition, roundFeeRate, FEE_TIER_LABELS, the /core, /funding-view and main barrels
 * Faked:  nothing; the tier values are captured api.ordpool.space answers
 * Proves: which tiles a rate selects and where the marker sits, at the precision the tiles show.
 */
import { describe, expect, it } from '@jest/globals';

import type { RecommendedFees } from '../cat21-mint/cat21.service.types.js';
import { preciseFeesFixture } from '../cat21-mint/precise-fees.fixtures.js';
import * as core from '../core.js';
import * as fundingView from '../funding-view/index.js';
import * as main from '../index.js';
import { feeTierMarkerPosition, matchFeeTiers } from './fee-tier-marker.js';

// api.ordpool.space/api/v1/fees/recommended, 2026-12-12T09:32:21Z: two pairs of tiers on the same rate
const RECOMMENDED_EQUAL_PAIRS: RecommendedFees = { fastestFee: 3, halfHourFee: 3, hourFee: 1, economyFee: 1, minimumFee: 1 };
// api.ordpool.space/api/v1/fees/precise, 2026-12-12T09:32:22Z: shown as 0.2 | 0.9 | 1.87 | 2.53
const PRECISE: RecommendedFees = { fastestFee: 2.534, halfHourFee: 1.866, hourFee: 0.899, economyFee: 0.2, minimumFee: 0.1 };

describe('matchFeeTiers', () => {
  it('selects both tiles of a pair on the same rate', () => {
    expect(matchFeeTiers(1, RECOMMENDED_EQUAL_PAIRS)).toEqual(['economyFee', 'hourFee']);
    expect(matchFeeTiers(3, RECOMMENDED_EQUAL_PAIRS)).toEqual(['halfHourFee', 'fastestFee']);
    expect(matchFeeTiers(2, RECOMMENDED_EQUAL_PAIRS)).toEqual([]);
  });

  it('compares at the two decimals the tiles show', () => {
    expect(matchFeeTiers(1.87, PRECISE)).toEqual(['halfHourFee']);
    expect(matchFeeTiers(1.866, PRECISE)).toEqual(['halfHourFee']);
    expect(matchFeeTiers(2.53, PRECISE)).toEqual(['fastestFee']);
    expect(matchFeeTiers(0.9, PRECISE)).toEqual(['hourFee']);
    expect(matchFeeTiers(0.2, PRECISE)).toEqual(['economyFee']);
    expect(matchFeeTiers(1.86, PRECISE)).toEqual([]);
    expect(matchFeeTiers(1.88, PRECISE)).toEqual([]);
  });

  it('the fixture from 2026-12-08 selects the tile a click on 1.81 came from', () => {
    expect(matchFeeTiers(1.81, preciseFeesFixture())).toEqual(['halfHourFee']);
    expect(matchFeeTiers(3.01, preciseFeesFixture())).toEqual(['fastestFee']);
  });

  it('takes the precision a page shows', () => {
    expect(matchFeeTiers(1.9, PRECISE, 1)).toEqual(['halfHourFee']);
    expect(matchFeeTiers(1.87, PRECISE, 1)).toEqual(['halfHourFee']);
    expect(matchFeeTiers(1.87, PRECISE, 3)).toEqual([]);
    expect(matchFeeTiers(1.866, PRECISE, 3)).toEqual(['halfHourFee']);
    expect(matchFeeTiers(1, PRECISE, 0)).toEqual(['hourFee']);
    expect(matchFeeTiers(0, PRECISE, 0)).toEqual(['economyFee']);
  });

  it('a tier that is not a number is never selected, the others still are', () => {
    expect(matchFeeTiers(1, { ...RECOMMENDED_EQUAL_PAIRS, economyFee: Number.NaN })).toEqual(['hourFee']);
  });

  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['null', null],
    ['undefined', undefined],
    ['a negative rate', -1],
  ])('selects nothing for %s', (_label, rate) => {
    expect(matchFeeTiers(rate, RECOMMENDED_EQUAL_PAIRS)).toEqual([]);
  });

  it('selects nothing without a recommendation or with an unusable precision', () => {
    expect(matchFeeTiers(1, null)).toEqual([]);
    expect(matchFeeTiers(1, undefined)).toEqual([]);
    expect(matchFeeTiers(1, RECOMMENDED_EQUAL_PAIRS, -1)).toEqual([]);
    expect(matchFeeTiers(1, RECOMMENDED_EQUAL_PAIRS, 1.5)).toEqual([]);
  });
});

describe('feeTierMarkerPosition', () => {
  it('sits in the middle of each tile on its shown rate', () => {
    expect([0.2, 0.9, 1.87, 2.53].map(rate => feeTierMarkerPosition(rate, PRECISE))).toEqual([0.125, 0.375, 0.625, 0.875]);
    expect(feeTierMarkerPosition(1.866, PRECISE)).toBe(0.625);
  });

  it('is linear in the rate between two tiles', () => {
    expect(feeTierMarkerPosition(1.3, PRECISE)).toBeCloseTo(0.375 + (0.25 * (1.3 - 0.9)) / (1.87 - 0.9), 12);
    expect(feeTierMarkerPosition(2.2, PRECISE)).toBeCloseTo(0.625 + (0.25 * (2.2 - 1.87)) / (2.53 - 1.87), 12);
    expect(feeTierMarkerPosition(0.55, PRECISE)).toBeCloseTo(0.125 + (0.25 * (0.55 - 0.2)) / (0.9 - 0.2), 12);
  });

  it('places the rate at the shown precision: 1.868 is on the tile at 2 decimals, right of it at 3', () => {
    expect(feeTierMarkerPosition(1.868, PRECISE)).toBe(0.625);
    expect(feeTierMarkerPosition(1.868, PRECISE, 3)).toBeCloseTo(0.625 + (0.25 * (1.868 - 1.866)) / (2.534 - 1.866), 12);
  });

  it('below the slowest tile: linear from the 0.1 sat/vB min relay fee at 0', () => {
    expect(feeTierMarkerPosition(0.15, PRECISE)).toBeCloseTo(0.0625, 12);
    expect(feeTierMarkerPosition(0.1, PRECISE)).toBe(0);
  });

  it('below the min relay fee it stays at the left edge', () => {
    expect(feeTierMarkerPosition(0.05, PRECISE)).toBe(0);
    expect(feeTierMarkerPosition(0, PRECISE)).toBe(0);
    expect(feeTierMarkerPosition(1e-7, PRECISE)).toBe(0);
  });

  it('above the fastest tile: linear up to the right edge at twice its rate, and no further', () => {
    expect(feeTierMarkerPosition(3.79, PRECISE)).toBeCloseTo(0.875 + (0.125 * (3.79 - 2.53)) / 2.53, 12);
    expect(feeTierMarkerPosition(5.06, PRECISE)).toBe(1);
    expect(feeTierMarkerPosition(5.07, PRECISE)).toBe(1);
    expect(feeTierMarkerPosition(1000, PRECISE)).toBe(1);
  });

  it('a pair on the same rate is one point between its two tiles', () => {
    expect(feeTierMarkerPosition(1, RECOMMENDED_EQUAL_PAIRS)).toBe(0.25);
    expect(feeTierMarkerPosition(3, RECOMMENDED_EQUAL_PAIRS)).toBe(0.75);
    expect(feeTierMarkerPosition(2, RECOMMENDED_EQUAL_PAIRS)).toBe(0.5);
    expect(feeTierMarkerPosition(0.55, RECOMMENDED_EQUAL_PAIRS)).toBeCloseTo(0.125, 12);
    expect(feeTierMarkerPosition(4.5, RECOMMENDED_EQUAL_PAIRS)).toBeCloseTo(0.875, 12);
    expect(feeTierMarkerPosition(6, RECOMMENDED_EQUAL_PAIRS)).toBe(1);
  });

  it('four tiles on one rate are one point in the middle of the strip', () => {
    const flat = { ...RECOMMENDED_EQUAL_PAIRS, halfHourFee: 1, fastestFee: 1 };
    expect(feeTierMarkerPosition(1, flat)).toBe(0.5);
    expect(feeTierMarkerPosition(0.55, flat)).toBeCloseTo(0.25, 12);
    expect(feeTierMarkerPosition(1.5, flat)).toBeCloseTo(0.75, 12);
    expect(feeTierMarkerPosition(2, flat)).toBe(1);
  });

  it('a slowest tier at the min relay fee leaves nothing below it but the left edge', () => {
    const atFloor = { ...PRECISE, economyFee: 0.1 };
    expect(feeTierMarkerPosition(0.1, atFloor)).toBe(0.125);
    expect(feeTierMarkerPosition(0.09, atFloor)).toBe(0);
  });

  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a negative rate', -0.5],
    ['null', null],
    ['undefined', undefined],
  ])('null for %s', (_label, rate) => {
    expect(feeTierMarkerPosition(rate, PRECISE)).toBeNull();
  });

  it.each([
    ['no recommendation', null],
    ['an undefined recommendation', undefined],
    ['a tier that is NaN', { ...PRECISE, hourFee: Number.NaN }],
    ['a tier that is Infinity', { ...PRECISE, fastestFee: Number.POSITIVE_INFINITY }],
    ['a tier of 0', { ...PRECISE, economyFee: 0 }],
    ['a tier that shows as 0', { ...PRECISE, economyFee: 0.004 }],
    ['a negative tier', { ...PRECISE, economyFee: -0.2 }],
    ['tiers out of order', { ...PRECISE, hourFee: 1.9 }],
  ] as [string, RecommendedFees | null | undefined][])('null for %s', (_label, tiers) => {
    expect(feeTierMarkerPosition(1, tiers)).toBeNull();
  });

  it('null for a precision that is not a whole number of zero or more', () => {
    expect(feeTierMarkerPosition(1, PRECISE, -1)).toBeNull();
    expect(feeTierMarkerPosition(1, PRECISE, 0.5)).toBeNull();
  });

  it('reaches the wallet through /core and the sites through /funding-view and the main entry', () => {
    expect([core.feeTierMarkerPosition, fundingView.feeTierMarkerPosition, main.feeTierMarkerPosition]).toEqual([
      feeTierMarkerPosition, feeTierMarkerPosition, feeTierMarkerPosition,
    ]);
    expect([core.matchFeeTiers, fundingView.matchFeeTiers, main.matchFeeTiers]).toEqual([matchFeeTiers, matchFeeTiers, matchFeeTiers]);
  });
});
