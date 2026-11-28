/**
 * @test-kind unit
 * Real:   feeSatsAtRate
 * Faked:  nothing
 * Proves: the fee in sats at any fractional rate is a whole number, never below
 *         vsize x rate (the effective rate never drops under the chosen one),
 *         never below what Bitcoin Core v30.2 requires at that rate
 *         (`CFeeRate::GetFee` = `EvaluateFeeUp`, integer sat/kvB, rounded up),
 *         and less than one sat above the exact product
 */
import { describe, expect, it } from '@jest/globals';

import { feeSatsAtRate } from './fee-sats.js';

/** Bitcoin Core's required fee: integer sat/kvB times vsize, divided by 1000, rounded up. */
const coreRequiredFee = (vsize: number, satPerKvb: number): number =>
  Math.floor((satPerKvb * vsize + 999) / 1000);

describe('feeSatsAtRate', () => {
  it.each([
    // [vsize, rate, fee]
    [154, 0.1, 16], // 15.4: Core requires 16, the nearest sat (15) is refused
    [141, 0.85, 120], // 119.85
    [100, 1.501, 151], // 150.1
    [111, 1.5, 167], // 166.5
    [200, 3.51, 702], // exact
    [100, 1.1, 110], // 110.00000000000001 in f64 is 110
    [154, 17.3, 2665], // 2664.2
    [141, 5, 705], // integer rate, exact
  ])('%i vB at %s sat/vB costs %i sats', (vsize, rate, fee) => {
    expect(feeSatsAtRate(vsize, rate)).toBe(fee);
  });

  // Every rate a picker offers (0.1 to 50 sat/vB in steps of 0.001) against a
  // spread of real tx sizes, from a 1-input mint to a large batch reveal.
  const VSIZES = [1, 57, 110, 141, 153, 154, 155, 212, 333, 999, 1_234, 4_321, 99_999];
  const RATES_MILLI: number[] = [];
  for (let m = 100; m <= 50_000; m += 7) RATES_MILLI.push(m);
  RATES_MILLI.push(101, 501, 850, 1_501, 1_830, 3_510);

  it('is whole, covers the chosen rate, meets Core, and overpays by less than a sat', () => {
    const failures: string[] = [];
    for (const vsize of VSIZES) {
      for (const milli of RATES_MILLI) {
        const rate = milli / 1000;
        const fee = feeSatsAtRate(vsize, rate);
        const exactMilli = milli * vsize; // the product in millisats, exact in integers
        if (!Number.isInteger(fee)) failures.push(`${vsize}@${rate}: ${fee} not whole`);
        if (fee * 1000 < exactMilli) failures.push(`${vsize}@${rate}: ${fee} below the chosen rate`);
        if (fee < coreRequiredFee(vsize, milli)) failures.push(`${vsize}@${rate}: ${fee} below Core`);
        if (fee * 1000 - exactMilli >= 1000) failures.push(`${vsize}@${rate}: ${fee} overpays a whole sat`);
      }
    }
    expect(failures).toEqual([]);
  });
});
