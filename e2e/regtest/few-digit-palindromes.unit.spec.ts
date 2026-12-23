/**
 * @test-kind unit
 * Real:   firstFewDigitPalindrome, isFewDigitPalindrome
 * Faked:  nothing
 * Proves: the palindrome a seeded coin starts on is the one that looking at every sat finds, and a block without one is
 *         told apart, also where the next one is hundreds of millions of sats away
 */
import { describe, expect, it } from '@jest/globals';

import { firstFewDigitPalindrome, isFewDigitPalindrome } from './regtest-helpers';

/** Every few-digit palindrome of a range, by looking at each sat. */
function lookedAt(from: number, end: number): number[] {
  const found: number[] = [];
  for (let sat = from; sat < end; sat++) if (isFewDigitPalindrome(sat)) found.push(sat);
  return found;
}

/** The same range, from one answer to the next. */
function workedOut(from: number, end: number): number[] {
  const found: number[] = [];
  for (let sat = firstFewDigitPalindrome(from, end); sat !== null; sat = firstFewDigitPalindrome(sat + 1, end)) found.push(sat);
  return found;
}

describe('firstFewDigitPalindrome', () => {
  it.each([
    ['every number of up to six digits', 0, 1_000_000, 1999],
    ['the change from ten to eleven digits', 9_999_900_000, 10_000_200_000, 3],
    ['the first sats of block 54', 270_000_001_000, 270_003_000_000, 1],
    ['a range without one, in block 259', 1_022_500_001_000, 1_022_502_000_000, 0],
    ['a range that ends on one, which is not part of it', 122, 131, 0],
  ])('finds what looking at every sat finds: %s', (_, from, end, count) => {
    const found = workedOut(from, end);
    expect({ found, count: found.length }).toEqual({ found: lookedAt(from, end), count });
  });

  it.each<[string, number, number, number | null]>([
    ['block 139 holds the first one 555,554,596 sats further', 695_000_001_000, 700_000_000_000, 695_555_555_596],
    ['block 259 holds none', 1_022_500_001_000, 1_025_000_000_000, null],
  ])('%s', (_, from, end, sat) => {
    expect(firstFewDigitPalindrome(from, end)).toBe(sat);
  });
});
