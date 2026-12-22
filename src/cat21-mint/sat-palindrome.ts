/**
 * The palindrome sats the content scan counts as rare: five subforms of the
 * decimal palindrome, as Xverse lists them. An ordinary palindrome and a name
 * palindrome are not among them, by the maintainer's decision: a palindrome
 * warning means the coin carries something valuable. Definitions, sources
 * and the narrower reading taken wherever Xverse is ambiguous are in
 * `docs/sat-palindrome-mapping.md`; `PALINDROME_KINDS` below is the same table.
 *
 * Pure. A range can hold 10^8 sats or more, so nothing walks it sat by sat:
 * the palindromes between its bounds are generated, one step per candidate.
 */

import { firstSatOfBlock, locateSat } from './sat-rarity.helper.js';
import { drain, Steps } from './time-slices.js';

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

/** Candidates tried between two pauses of the search: well under a millisecond of work. */
const CANDIDATES_PER_STEP = 256;

/** `n` with its decimal digits reversed. */
function reverseDigits(n: number): number {
  let out = 0;
  for (let rest = n; rest > 0; rest = Math.floor(rest / 10)) out = out * 10 + (rest % 10);
  return out;
}

/** A block of at least two distinct digits, itself a palindrome, repeated twice or more. */
function isPerfectPalinception(sat: number): boolean {
  const s = String(sat);
  for (let p = 3; p <= s.length / 2; p++) {
    if (s.length % p !== 0) continue;
    const block = s.slice(0, p);
    if (block.repeat(s.length / p) === s && new Set(block).size >= 2 && isDecimalPalindrome(BigInt(block))) return true;
  }
  return false;
}

/** How many distinct decimal digits `n` has. */
function distinctDigitCount(n: number): number {
  let seen = n === 0 ? 1 : 0;
  for (let rest = n; rest > 0; rest = Math.floor(rest / 10)) seen |= 1 << (rest % 10);
  let count = 0;
  for (; seen > 0; seen &= seen - 1) count++;
  return count;
}

/** Whether a sat was mined in a block of palindromic height. Remembers the last block, which a run of nearby sats shares. */
function palindromicBlockCheck(): (sat: number) => boolean {
  let first = 0;
  let next = 0;
  let palindromic = false;
  return (sat) => {
    if (sat < first || sat >= next) {
      const { block } = locateSat(BigInt(sat));
      first = Number(firstSatOfBlock(block));
      next = Number(firstSatOfBlock(block + 1));
      palindromic = isDecimalPalindrome(BigInt(block));
    }
    return palindromic;
  };
}

/** The rare forms a decimal palindrome has; none for an ordinary one. */
function rareKindsOfPalindrome(sat: number, inPalindromicBlock: boolean): SatPalindromeKind[] {
  const kinds: SatPalindromeKind[] = [];
  const digits = distinctDigitCount(sat);
  if (digits <= 3) kinds.push((['palindrome-1d', 'palindrome-2d', 'palindrome-3d'] as const)[digits - 1]);
  if (digits >= 2 && isPerfectPalinception(sat)) kinds.push('perfect-palinception');
  if (inPalindromicBlock) kinds.push('paliblock');
  return kinds;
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
  ranges: ReadonlyArray<readonly [bigint | number, bigint | number]>,
  limit: number,
): SatPalindromeHit[] | null {
  return drain(palindromeSatSteps(ranges, limit));
}

/**
 * `findPalindromeSats` as a search that can pause, inside a range too.
 *
 * Every rare form is a decimal palindrome, and the first half of its digits
 * fixes a palindrome, so only the halves between a range's bounds can give
 * one: one or two for a 16-digit range of 10 000 sats, 50 000 at most for a
 * whole early block. Plain numbers: a sat number stays below 2^53 (ord's
 * supply is 2 099 999 997 690 000).
 */
export function* palindromeSatSteps(
  ranges: ReadonlyArray<readonly [bigint | number, bigint | number]>,
  limit: number,
): Steps<SatPalindromeHit[] | null> {
  const hits: SatPalindromeHit[] = [];
  const inPalindromicBlock = palindromicBlockCheck();
  let coinOffset = 0;
  let tried = 0;
  for (const [from, to] of ranges) {
    const start = Number(from);
    const end = Number(to);
    if (end <= start) continue;
    const last = end - 1;
    for (let length = String(start).length; length <= String(last).length; length++) {
      const lo = Math.max(start, length === 1 ? 0 : 10 ** (length - 1));
      const hi = Math.min(last, 10 ** length - 1);
      const scale = 10 ** Math.floor(length / 2);
      const lastHalf = Math.floor(hi / scale);
      for (let half = Math.floor(lo / scale); half <= lastHalf; half++) {
        // An odd length has a middle digit, which is not mirrored.
        const sat = half * scale + reverseDigits(length % 2 === 0 ? half : Math.floor(half / 10));
        if (sat >= lo && sat <= hi) {
          for (const kind of rareKindsOfPalindrome(sat, inPalindromicBlock(sat))) {
            hits.push({ sat: BigInt(sat), offset: coinOffset + sat - start, kind });
          }
          if (hits.length > limit) return null;
        }
        if (++tried % CANDIDATES_PER_STEP === 0) yield;
      }
    }
    coinOffset += end - start;
  }
  return hits.sort((a, b) => a.offset - b.offset || a.kind.localeCompare(b.kind));
}
