/**
 * @test-kind unit
 * Real:   FEE_TIER_LABELS, the /core and main barrels
 * Faked:  nothing
 * Proves: the fee strip's tiers in order, each label on the mempool recommendation it names.
 */
import { describe, expect, it } from '@jest/globals';

import * as core from '../core.js';
import * as main from '../index.js';
import { FEE_TIER_LABELS } from './fee-tier-labels.js';

describe('FEE_TIER_LABELS', () => {
  it('lists the tiers slowest first, each on its recommendation key', () => {
    expect(FEE_TIER_LABELS).toEqual([
      { key: 'economyFee', label: 'No priority' },
      { key: 'hourFee', label: 'Low' },
      { key: 'halfHourFee', label: 'Medium' },
      { key: 'fastestFee', label: 'High' },
    ]);
  });

  it('reaches the wallet through /core and the sites through the main entry', () => {
    expect([core.FEE_TIER_LABELS, main.FEE_TIER_LABELS]).toEqual([FEE_TIER_LABELS, FEE_TIER_LABELS]);
    expect([core.FEE_TIER_LABELS.length, main.FEE_TIER_LABELS[0]?.label]).toEqual([4, 'No priority']);
  });
});
