import { describe, expect, it } from '@jest/globals';

import { FEE_RATE_DISPLAY_DECIMALS, roundFeeRate, roundRecommendedFees } from './fee-rate-display.js';

describe('roundFeeRate', () => {
  it('keeps at most two decimals, rounding half up', () => {
    expect(roundFeeRate(2.793)).toBe(2.79);
    expect(roundFeeRate(2.795)).toBe(2.8);
    expect(roundFeeRate(0.698)).toBe(0.7);
    expect(roundFeeRate(0.2)).toBe(0.2);
    expect(roundFeeRate(3)).toBe(3);
    expect(roundFeeRate(2.675)).toBe(2.68);
    expect(roundFeeRate(0.14)).toBe(0.14);
  });

  it('rounds 1.005 up, where binary rate * 100 would round it down', () => {
    expect(roundFeeRate(1.005)).toBe(1.01);
  });

  it('keeps the 0.1 sat/vB min relay fee exact', () => {
    expect(roundFeeRate(0.1)).toBe(0.1);
  });

  it('shows two decimals unless a page passes its own precision', () => {
    expect(FEE_RATE_DISPLAY_DECIMALS).toBe(2);
    expect(roundFeeRate(1.866, 1)).toBe(1.9);
    expect(roundFeeRate(2.75, 1)).toBe(2.8);
    expect(roundFeeRate(2.5, 0)).toBe(3);
    expect(roundFeeRate(1.866, 3)).toBe(1.866);
    expect(roundFeeRate(1.0005, 3)).toBe(1.001);
  });

  it('rounds a rate JavaScript prints in exponent notation', () => {
    expect(roundFeeRate(1e-7)).toBe(0);
    expect(roundFeeRate(1.25e-5, 5)).toBe(0.00001);
    expect(roundFeeRate(1.5e-5, 5)).toBe(0.00002);
    expect(roundFeeRate(1e21)).toBe(1e21);
  });

  it('passes a non-finite rate through', () => {
    expect(roundFeeRate(Number.NaN)).toBeNaN();
    expect(roundFeeRate(Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('roundRecommendedFees', () => {
  it('rounds every tier of a captured /api/v1/fees/precise answer', () => {
    // api.ordpool.space/api/v1/fees/precise, 2026-12-08T14:13:21Z
    expect(roundRecommendedFees({ fastestFee: 3.012, halfHourFee: 1.812, hourFee: 0.861, economyFee: 0.2, minimumFee: 0.1 }))
      .toEqual({ fastestFee: 3.01, halfHourFee: 1.81, hourFee: 0.86, economyFee: 0.2, minimumFee: 0.1 });
  });
});
