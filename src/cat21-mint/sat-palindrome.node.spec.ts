/**
 * @test-kind unit
 * Real:   findPalindromeSats, palindromesBetween, isDecimalPalindrome,
 *         locateSat
 * Faked:  nothing
 * Proves: the five rare palindrome forms are found exactly as an independent
 *         sat-by-sat reading of their definitions finds them, each on the
 *         first and the last sat of a range, with its offset in the coin; an
 *         ordinary palindrome is no hit; a 10^8-sat range is answered by
 *         generating, not walking; and more hits than the limit answer null
 *         (not checked), never a short list
 */
import { describe, expect, it } from '@jest/globals';

import { findPalindromeSats, isDecimalPalindrome, palindromesBetween, SatPalindromeKind } from './sat-palindrome.js';
import { locateSat } from './sat-rarity.helper.js';

/** The definitions, read straight off the mapping doc, one sat at a time. */
function kindsOf(sat: bigint): SatPalindromeKind[] {
  const s = sat.toString();
  if (!isDecimalPalindrome(sat)) return [];
  const kinds: SatPalindromeKind[] = [];
  const distinct = new Set(s).size;
  if (distinct === 1) kinds.push('palindrome-1d');
  if (distinct === 2) kinds.push('palindrome-2d');
  if (distinct === 3) kinds.push('palindrome-3d');
  for (let p = 1; p < s.length; p++) {
    const block = s.slice(0, p);
    if (s.length % p === 0 && block.repeat(s.length / p) === s && new Set(block).size >= 2) {
      kinds.push('perfect-palinception');
      break;
    }
  }
  if (isDecimalPalindrome(BigInt(locateSat(sat).block))) kinds.push('paliblock');
  return kinds.sort();
}

function walk(ranges: Array<[bigint, bigint]>) {
  const hits: Array<{ sat: bigint; offset: number; kind: SatPalindromeKind }> = [];
  let offset = 0;
  for (const [start, end] of ranges) {
    for (let sat = start; sat < end; sat++, offset++) {
      for (const kind of kindsOf(sat)) hits.push({ sat, offset, kind });
    }
  }
  return hits.sort((a, b) => a.offset - b.offset || a.kind.localeCompare(b.kind));
}

describe('ord parity', () => {
  it('decimal palindromes as ord: 0 and 11 are, 10 is not', () => {
    expect([0n, 10n, 11n].map(isDecimalPalindrome)).toEqual([true, false, true]);
  });
});

describe('palindromesBetween', () => {
  it.each([1, 2, 3, 10])('with at most %i distinct digits: what filtering every number finds', (maxDistinct) => {
    const expected: bigint[] = [];
    for (let n = 0n; n <= 30_000n; n++) if (isDecimalPalindrome(n) && new Set(n.toString()).size <= maxDistinct) expected.push(n);
    expect(palindromesBetween(0n, 30_000n, maxDistinct, 100_000)).toEqual(expected);
  });

  it('more than the limit answers null', () => {
    expect(palindromesBetween(0n, 30_000n, 10, 5)).toBeNull();
  });
});

describe('findPalindromeSats', () => {
  const EXAMPLES: Array<[SatPalindromeKind, bigint]> = [
    ['palindrome-1d', 1_111_111_111_111_111n],
    ['palindrome-2d', 1_211_111_111_111_121n],
    ['palindrome-3d', 1_231_111_111_111_321n],
    ['perfect-palinception', 1_234_432_112_344_321n],
    // Block 11 is palindromic; this palindrome inside it has five distinct
    // digits and an 11-digit length, so it is no other form.
    ['paliblock', 55_123_432_155n],
  ];

  it.each(EXAMPLES)('%s %s is that form by the definitions', (kind, sat) => {
    expect(kindsOf(sat)).toContain(kind);
  });

  it.each(EXAMPLES)('%s on the first sat of a range', (kind, sat) => {
    const hits = findPalindromeSats([[sat, sat + 50n]], 100)!;
    expect(hits).toContainEqual({ sat, offset: 0, kind });
  });

  it.each(EXAMPLES)('%s on the last sat of the second range, offset counted across both', (kind, sat) => {
    const hits = findPalindromeSats([[1_000n, 1_100n], [sat - 49n, sat + 1n]], 1_000)!;
    expect(hits).toContainEqual({ sat, offset: 100 + 49, kind });
  });

  it('an ordinary palindrome is no hit', () => {
    const sat = 1_234_567_887_654_321n;
    expect(isDecimalPalindrome(sat)).toBe(true);
    expect(kindsOf(sat)).toEqual([]);
    expect(findPalindromeSats([[sat - 10n, sat + 10n]], 100)).toEqual([]);
  });

  it.each<[string, Array<[bigint, bigint]>]>([
    ['block 0, where every palindrome is a paliblock', [[0n, 200_000n]]],
    ['inside palindromic block 11', [[55_123_000_000n, 55_124_000_000n]]],
    ['around a 1D and a 2D palindrome', [[1_111_111_111_000_000n, 1_111_111_111_300_000n]]],
    ['a short range whose palindrome mirrors zeros', [[1_000_000_000_000_000n, 1_000_000_000_000_100n]]],
    ['a short range of odd digit count, middle digit not mirrored', [[111_111_121_111_000n, 111_111_121_112_000n]]],
    ['a short range across a change of digit count', [[99_999_999_999_000n, 100_000_000_001_000n]]],
    ['a short range from palindromic block 11 into block 12', [[59_999_990_000n, 60_000_010_000n]]],
    ['a short range from block 10 into palindromic block 11', [[54_999_990_000n, 55_000_010_000n]]],
  ])('%s: the same hits as a sat-by-sat reading of the definitions', (_name, ranges) => {
    expect(findPalindromeSats(ranges, 100_000)).toEqual(walk(ranges));
  });

  it('a 10^8-sat range is answered by generating, not walking', () => {
    const start = 1_234_432_100_000_000n;
    const hits = findPalindromeSats([[start, start + 100_000_000n]], 1_000)!;
    expect(hits).toContainEqual({ sat: 1_234_432_112_344_321n, offset: Number(1_234_432_112_344_321n - start), kind: 'perfect-palinception' });
    for (const h of hits) expect(kindsOf(h.sat)).toContain(h.kind);
  });

  it('more hits than the limit answer null', () => {
    expect(findPalindromeSats([[0n, 200_000n]], 5)).toBeNull();
  });

  it('a range starting one sat after a perfect palinception does not report it', () => {
    const sat = 1_234_432_112_344_321n;
    expect(findPalindromeSats([[sat + 1n, sat + 100n]], 100)).toEqual([]);
  });
});
