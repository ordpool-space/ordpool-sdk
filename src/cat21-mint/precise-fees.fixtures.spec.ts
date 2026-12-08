import { describe, expect, it } from '@jest/globals';

import { preciseFeesFixture } from './precise-fees.fixtures.js';

describe('preciseFeesFixture', () => {
  it('reproduces the captured /api/v1/fees/precise response exactly', () => {
    expect(preciseFeesFixture()).toEqual({
      fastestFee: 3.012, halfHourFee: 1.812, hourFee: 0.861, economyFee: 0.2, minimumFee: 0.1,
    });
  });

  it('lets a spec state a spread at its own call site', () => {
    const spread = preciseFeesFixture({ fastestFee: 40 });
    expect(spread.fastestFee).toBe(40);
    expect(spread.minimumFee).toBe(0.1);
  });
});
