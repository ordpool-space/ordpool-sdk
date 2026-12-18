/**
 * The palindrome sats the content scan counts as rare: five subforms of the
 * decimal palindrome, as Xverse lists them. An ordinary palindrome and a name
 * palindrome are not among them, by the maintainer's decision: a palindrome
 * warning means the coin carries something valuable. Definitions, sources
 * and the narrower reading taken wherever Xverse is ambiguous are in
 * `docs/sat-palindrome-mapping.md`; `PALINDROME_KINDS` below is the same table.
 *
 * Pure. A range can hold 10^8 sats or more, so nothing walks it sat by sat:
 * each form is generated between the range's bounds, one step per candidate.
 */

import { firstSatOfBlock, locateSat } from './sat-rarity.helper.js';

export type SatPalindromeKind =
  | 'palindrome-1d'
  | 'palindrome-2d'
  | 'palindrome-3d'
  | 'perfect-palinception'
  | 'paliblock';

/** The mapping table: kind, market name, and the reading the code implements. */
export const PALINDROME_KINDS: ReadonlyArray<{ kind: SatPalindromeKind; label: string; reading: string }> = [
  { kind: 'palindrome-1d', label: '1D palindrome', reading: 'every digit of the sat number is the same digit (0..9 included)' },
  { kind: 'palindrome-2d', label: '2D palindrome', reading: 'a decimal palindrome with exactly two distinct digits' },
  { kind: 'palindrome-3d', label: '3D palindrome', reading: 'a decimal palindrome with exactly three distinct digits' },
  { kind: 'perfect-palinception', label: 'Perfect palinception', reading: 'the sat number is one block of digits repeated at least twice, the block holding at least two distinct digits and itself a palindrome, so the whole number is one' },
  { kind: 'paliblock', label: 'Paliblock palindrome', reading: "a decimal palindrome mined in a block whose height is a decimal palindrome (ord's palindrome test for both)" },
];

/** ord's `Sat::palindrome`. */
export function isDecimalPalindrome(n: bigint): boolean {
  const s = n.toString();
  return s === [...s].reverse().join('');
}

const distinctDigits = (n: bigint): number => new Set(n.toString()).size;

/** The palindrome of `length` digits whose first half is `half`. */
function mirror(half: string, length: number): bigint {
  return BigInt(half + [...half.slice(0, Math.floor(length / 2))].reverse().join(''));
}

/**
 * Every decimal palindrome in `[lo, hi]` with at most `maxDistinct` distinct
 * digits, ascending. A depth-first search over the first half of the digits,
 * pruned by the digit count and by the range: a prefix whose largest
 * completion lies below the range, or whose smallest lies above it, is never
 * extended. Null when there are more than `limit`.
 */
export function palindromesBetween(lo: bigint, hi: bigint, maxDistinct: number, limit: number): bigint[] | null {
  const out: bigint[] = [];
  if (hi < lo) return out;
  const loLen = lo.toString().length;
  const hiLen = hi.toString().length;
  for (let length = loLen; length <= hiLen; length++) {
    const halfLen = Math.ceil(length / 2);
    const walk = (prefix: string, digits: ReadonlySet<string>): boolean => {
      const rest = halfLen - prefix.length;
      if (mirror(prefix + '9'.repeat(rest), length) < lo) return true;
      if (mirror(prefix + '0'.repeat(rest), length) > hi) return true;
      if (rest === 0) {
        out.push(mirror(prefix, length));
        return out.length <= limit;
      }
      const first = prefix === '' && length > 1 ? 1 : 0;
      for (let d = first; d <= 9; d++) {
        const c = String(d);
        const next = digits.has(c) ? digits : new Set([...digits, c]);
        if (next.size <= maxDistinct && !walk(prefix + c, next)) return false;
      }
      return true;
    };
    if (!walk('', new Set())) return null;
  }
  return out;
}

/**
 * Every perfect palinception in `[lo, hi]`: a block `s` of `p` digits repeated
 * `length / p >= 2` times, `s` a palindrome with at least two distinct
 * digits. The candidate blocks lie between the leading `p` digits of the
 * range's bounds, so a narrow range costs a handful of steps.
 */
function perfectPalinceptionsBetween(lo: bigint, hi: bigint, limit: number): bigint[] | null {
  const out = new Set<bigint>();
  if (hi < lo) return [];
  for (let length = lo.toString().length; length <= hi.toString().length; length++) {
    const floor = 10n ** BigInt(length - 1);
    const ceil = 10n ** BigInt(length) - 1n;
    const from = lo > floor ? lo : floor;
    const to = hi < ceil ? hi : ceil;
    // A palindromic block with two distinct digits has at least 3 digits.
    for (let p = 3; p <= length / 2; p++) {
      if (length % p !== 0) continue;
      const blocks = palindromesBetween(BigInt(from.toString().slice(0, p)), BigInt(to.toString().slice(0, p)), 10, limit);
      if (blocks === null) return null;
      for (const s of blocks) {
        if (distinctDigits(s) < 2) continue;
        const n = BigInt(s.toString().repeat(length / p));
        if (n >= lo && n <= hi) out.add(n);
        if (out.size > limit) return null;
      }
    }
  }
  return [...out].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Every paliblock palindrome in `[lo, hi]`: the palindromic block heights the
 * range touches, then the palindromes inside each such block's share of it.
 */
function paliblocksBetween(lo: bigint, hi: bigint, limit: number): bigint[] | null {
  const out: bigint[] = [];
  if (hi < lo) return out;
  const heights = palindromesBetween(BigInt(locateSat(lo).block), BigInt(locateSat(hi).block), 10, limit);
  if (heights === null) return null;
  for (const h of heights) {
    const blockLo = firstSatOfBlock(Number(h));
    const blockHi = firstSatOfBlock(Number(h) + 1) - 1n;
    const inBlock = palindromesBetween(blockLo > lo ? blockLo : lo, blockHi < hi ? blockHi : hi, 10, limit - out.length);
    if (inBlock === null) return null;
    for (const sat of inBlock) out.push(sat);
  }
  return out;
}

/** A rare palindrome sat inside a coin, with its offset in that coin. */
export interface SatPalindromeHit {
  sat: bigint;
  /** Position of the sat within the coin: sats before it in the ranges. */
  offset: number;
  kind: SatPalindromeKind;
}

/**
 * Every rare palindrome sat in ord's `sat_ranges` (half-open `[start, end)`,
 * in coin order), with each sat's offset in the coin. A sat of several kinds
 * is listed once per kind. Null when there are more than `limit` hits: the
 * coin is then not checked, never assumed clean.
 */
export function findPalindromeSats(
  ranges: ReadonlyArray<readonly [bigint, bigint]>,
  limit: number,
): SatPalindromeHit[] | null {
  const hits: SatPalindromeHit[] = [];
  let coinOffset = 0n;
  for (const [start, end] of ranges) {
    if (end > start) {
      const lo = start;
      const hi = end - 1n;
      const at = (sat: bigint) => Number(coinOffset + sat - start);
      const few = palindromesBetween(lo, hi, 3, limit - hits.length);
      if (few === null) return null;
      for (const sat of few) {
        hits.push({ sat, offset: at(sat), kind: (['palindrome-1d', 'palindrome-2d', 'palindrome-3d'] as const)[distinctDigits(sat) - 1] });
      }
      const perfect = perfectPalinceptionsBetween(lo, hi, limit - hits.length);
      if (perfect === null) return null;
      for (const sat of perfect) hits.push({ sat, offset: at(sat), kind: 'perfect-palinception' });
      const paliblock = paliblocksBetween(lo, hi, limit - hits.length);
      if (paliblock === null) return null;
      for (const sat of paliblock) hits.push({ sat, offset: at(sat), kind: 'paliblock' });
      coinOffset += end - start;
    }
  }
  return hits.sort((a, b) => a.offset - b.offset || a.kind.localeCompare(b.kind));
}
