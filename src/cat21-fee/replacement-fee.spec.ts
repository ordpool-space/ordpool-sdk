/**
 * @test-kind unit
 * Real:   minReplacementFeeSats, checkReplacementFee
 * Faked:  nothing
 * Proves: the replacement minimum follows Bitcoin Core v30.2's rules
 *         (src/policy/rbf.cpp PaysForRBF rule 3 + 4 with the 100 sat/kvB
 *         incremental relay fee rounded up, and PaysMoreThanConflicts' strict
 *         fee-rate increase compared as an exact fraction); one sat under the
 *         minimum is refused with the rule it breaks, the minimum passes
 */
import { describe, expect, it } from '@jest/globals';

import { checkReplacementFee, minReplacementFeeSats } from './replacement-fee.js';

describe('minReplacementFeeSats', () => {
  it.each([
    // [originalFee, originalVsize, replacementVsize, minimum, why]
    [1_000, 200, 200, 1_020, 'rule 4: +ceil(100 x 200 / 1000) = +20'],
    [1_000, 200, 205, 1_026, 'rule 4: +ceil(20.5) = +21; rate floor(1000 x 205 / 200) + 1 = 1026 is higher'],
    [1_000, 141, 141, 1_015, 'rule 4: +ceil(14.1) = +15'],
    [1_000, 200, 154, 1_016, 'a smaller replacement: rule 4 +16 beats the rate floor 771'],
    [141, 141, 141, 156, 'at 1 sat/vB: +15'],
    [15, 154, 154, 31, 'a min-relay original (0.1 sat/vB): +16'],
    [100_000, 200, 210, 105_001, 'a high-rate original grown 10 vB: the rate rule decides (105000 is equal, not above)'],
  ])('%i sats at %i vB, replaced at %i vB -> %i (%s)', (originalFeeSats, originalVsize, replacementVsize, minimum) => {
    expect(minReplacementFeeSats({ originalFeeSats, originalVsize, replacementVsize })).toBe(minimum);
  });
});

describe('checkReplacementFee', () => {
  const base = { originalFeeSats: 1_000, originalVsize: 200, replacementVsize: 200 };

  it('5.01 sat/vB over 200 vB (1002 sats) after 1000 sats is refused, naming rule 4 and the minimum', () => {
    expect(checkReplacementFee({ ...base, replacementFeeSats: 1_002 }))
      .toEqual({ ok: false, reason: 'fee-increase-below-incremental-relay', minimumFeeSats: 1_020 });
  });

  it('one sat under the minimum is refused, the minimum passes', () => {
    expect([1_019, 1_020].map((replacementFeeSats) => checkReplacementFee({ ...base, replacementFeeSats })))
      .toEqual([{ ok: false, reason: 'fee-increase-below-incremental-relay', minimumFeeSats: 1_020 }, { ok: true }]);
  });

  it('the same fee rate is refused by the rate rule even when the fee is higher', () => {
    // 1050 / 210 = 5 = 1000 / 200: not strictly above.
    expect(checkReplacementFee({ originalFeeSats: 1_000, originalVsize: 200, replacementVsize: 210, replacementFeeSats: 1_050 }))
      .toEqual({ ok: false, reason: 'feerate-not-above-original', minimumFeeSats: 1_051 });
  });

  it('a smaller replacement at a higher rate but a lower fee is refused by rule 3', () => {
    // 900 / 150 = 6 > 5, but 900 < 1000.
    expect(checkReplacementFee({ originalFeeSats: 1_000, originalVsize: 200, replacementVsize: 150, replacementFeeSats: 900 }))
      .toEqual({ ok: false, reason: 'fee-below-original', minimumFeeSats: 1_015 });
  });

  it('the minimum passes every rule across sizes and fees', () => {
    const failures: string[] = [];
    for (const originalVsize of [110, 141, 200, 333]) {
      for (const replacementVsize of [110, 141, 200, 333]) {
        for (const originalFeeSats of [15, 141, 1_000, 50_000]) {
          const args = { originalFeeSats, originalVsize, replacementVsize };
          const min = minReplacementFeeSats(args);
          const at = checkReplacementFee({ ...args, replacementFeeSats: min });
          const under = checkReplacementFee({ ...args, replacementFeeSats: min - 1 });
          if (!at.ok) failures.push(`${JSON.stringify(args)}: minimum ${min} refused`);
          if (under.ok) failures.push(`${JSON.stringify(args)}: ${min - 1} accepted`);
        }
      }
    }
    expect(failures).toEqual([]);
  });
});
