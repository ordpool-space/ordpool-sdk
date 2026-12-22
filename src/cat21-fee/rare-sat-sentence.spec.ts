/**
 * @test-kind unit
 * Real:   rareSatInSentence, coinAssetLines, PALINDROME_KINDS, isDecimalPalindrome
 * Faked:  nothing
 * Proves: a palindrome rare sat is named the same way in a sentence and in the notice's line, with the
 *         label of its kind; for the 1D, 2D and 3D kinds the number is the count of DISTINCT digits of the
 *         sat (not its length), checked on real palindromes of different lengths; a block rarity is named
 *         by its kind and block.
 */
import { describe, expect, it } from '@jest/globals';

import { coinAssetLines, rareSatInSentence } from './coin-card.js';
import { isDecimalPalindrome, PALINDROME_KINDS } from '../cat21-mint/sat-palindrome.js';
import type { RareSatOnCoin, UtxoAssetDetail } from '../cat21-core/ports.js';

const NOTHING: UtxoAssetDetail = { inscriptionIds: [], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false };
const lineOf = (r: RareSatOnCoin) => coinAssetLines({ ...NOTHING, rareSats: [r], moreRareSats: false })[0].text.replace(/ /g, ' ');
const sentenceOf = (r: RareSatOnCoin) => rareSatInSentence(r).replace(/ /g, ' ');
const distinct = (sat: string) => new Set(sat).size;

/** Real palindromes, each of its kind, of different lengths. */
const PALINDROMES: Array<[RareSatOnCoin['kind'], string]> = [
  ['palindrome-1d', '7'], ['palindrome-1d', '5555555555'],
  ['palindrome-2d', '121'], ['palindrome-2d', '5000000005'],
  ['palindrome-3d', '12321'], ['palindrome-3d', '45000400054'],
];

describe('a rare sat is named the same way in a sentence and in the notice', () => {
  it.each(PALINDROMES)('%s %s: the label of its kind in both, its number the count of distinct digits', (kind, sat) => {
    const r: RareSatOnCoin = { sat, offset: 0, block: 1, kind };
    const label = PALINDROME_KINDS.find((k) => k.kind === kind)!.label;
    expect({
      palindrome: isDecimalPalindrome(BigInt(sat)),
      distinctDigits: Number(label.charAt(0)) === distinct(sat),
      line: lineOf(r), sentence: sentenceOf(r),
    }).toEqual({
      palindrome: true, distinctDigits: true,
      line: `Rare sat: ${label} ${sat}`, sentence: `the rare sat ${sat} (${label})`,
    });
  });

  it('a block rarity by its kind and block, in both', () => {
    const r: RareSatOnCoin = { sat: '45000000000', offset: 0, block: 9, kind: 'uncommon' };
    expect({ line: lineOf(r), sentence: sentenceOf(r) }).toEqual({ line: 'Uncommon sat from block 9', sentence: 'the uncommon sat from block 9' });
  });
});
