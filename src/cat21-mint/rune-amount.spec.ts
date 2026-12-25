/**
 * The vectors in the first block are ord's own, transcribed from
 * `cat21-ord/crates/ordinals/src/pile.rs` (`Pile` display tests). They are the
 * reason this helper exists in one place: they decide the trailing-zero
 * question, and they decide it against the intuition that ord shows full
 * precision. ord does not.
 */

import { describe, expect, it } from '@jest/globals';

import { MAX_RUNE_DIVISIBILITY, formatRuneAmount, formatRunePile, readRuneBalance, readRuneBalances } from './rune-amount.js';

const U128_MAX = '340282366920938463463374607431768211455';

describe('formatRuneAmount: ord\'s own Pile vectors', () => {
  it.each([
    ['0', 0, '0'],
    ['25', 0, '25'],
    ['0', 1, '0'],
    ['1', 1, '0.1'],
    ['1', 2, '0.01'],
    ['10', 2, '0.1'],          // a trailing zero is stripped, not kept
    ['1100', 3, '1.1'],        // and so are several
    ['100', 2, '1'],           // a zero fraction drops the point entirely
    ['101', 2, '1.01'],
    [U128_MAX, 18, '340282366920938463463.374607431768211455'],
    [U128_MAX, 38, '3.40282366920938463463374607431768211455'],
  ])('%s base units at divisibility %i renders %s', (amount, divisibility, expected) => {
    expect(formatRuneAmount(amount as string, divisibility as number)).toBe(expected);
  });
});

describe('formatRuneAmount: precision', () => {
  it('never goes through a JS number, so a balance past 2^53 stays exact', () => {
    // One base unit above Number.MAX_SAFE_INTEGER. Through a number this
    // renders as ...992, the neighbouring double.
    expect(formatRuneAmount('9007199254740993', 0)).toBe('9007199254740993');
    expect(Number('9007199254740993').toString()).toBe('9007199254740992'); // the trap
  });

  it('keeps every digit of a u128 balance', () => {
    expect(formatRuneAmount(U128_MAX, 0)).toBe(U128_MAX);
  });

  it('takes a bigint as readily as a string', () => {
    expect(formatRuneAmount(1100n, 3)).toBe('1.1');
    expect(formatRuneAmount(BigInt(U128_MAX), 38)).toBe('3.40282366920938463463374607431768211455');
  });

  it('pads a fraction shorter than the divisibility', () => {
    expect(formatRuneAmount('6', 3)).toBe('0.006');
    expect(formatRuneAmount('60', 3)).toBe('0.06');
    expect(formatRuneAmount('1', 18)).toBe('0.000000000000000001');
  });

  it('never uses exponent notation, whatever the scale', () => {
    expect(formatRuneAmount('1', 38)).toBe(`0.${'0'.repeat(37)}1`);
    expect(formatRuneAmount('1', 38)).not.toContain('e');
  });
});

describe('formatRuneAmount: refusals', () => {
  it('refuses an amount that is not plain decimal base units', () => {
    // BigInt() would accept these and quietly mean something else.
    expect(() => formatRuneAmount('0x10', 0)).toThrow('decimal base units');
    expect(() => formatRuneAmount('', 0)).toThrow('decimal base units');
    expect(() => formatRuneAmount('1.5', 1)).toThrow('decimal base units');
    expect(() => formatRuneAmount('1e3', 0)).toThrow('decimal base units');
  });

  it('refuses a negative amount', () => {
    expect(() => formatRuneAmount('-1', 0)).toThrow('decimal base units');
    expect(() => formatRuneAmount(-1n, 0)).toThrow('cannot be negative');
  });

  it('refuses a divisibility ord would not accept', () => {
    expect(MAX_RUNE_DIVISIBILITY).toBe(38);
    expect(() => formatRuneAmount('1', -1)).toThrow('0..38');
    expect(() => formatRuneAmount('1', 39)).toThrow('0..38');
    expect(() => formatRuneAmount('1', 1.5)).toThrow('0..38');
  });
});

describe('formatRunePile: ord\'s complete rendering', () => {
  const NBSP = '\u00A0'; // written as an escape on purpose: invisible in source is the hazard

  /**
   * ord's OWN vectors, transcribed from `impl Display for Pile` in
   * `crates/ordinals/src/pile.rs` (ord 0.27.0). All twelve, not a selection:
   * this function exists so a rune row agrees with the explorer it links to,
   * and the only thing that establishes that is ord's own expectations.
   *
   * Transcribed rather than derived, so an ord bump is a diff against one
   * place. `symbol: None` in Rust is a rune with no symbol, which ord renders
   * with the currency sign.
   *
   * The pairs that earn their place are the zero-padded fractions: 1 at
   * divisibility 2 is `0.01`, not `0.1`. Losing the pad reports a balance ten
   * times too small.
   */
  it.each([
    ['0', 0, null, `0${NBSP}¤`],
    ['25', 0, null, `25${NBSP}¤`],
    ['0', 1, null, `0${NBSP}¤`],
    ['1', 1, null, `0.1${NBSP}¤`],
    ['1', 2, null, `0.01${NBSP}¤`],
    ['10', 2, null, `0.1${NBSP}¤`],
    ['1100', 3, null, `1.1${NBSP}¤`],
    ['100', 2, null, `1${NBSP}¤`],
    ['101', 2, null, `1.01${NBSP}¤`],
    ['340282366920938463463374607431768211455', 18, null,
      `340282366920938463463.374607431768211455${NBSP}¤`],
    ['340282366920938463463374607431768211455', 38, null,
      `3.40282366920938463463374607431768211455${NBSP}¤`],
    ['0', 0, '$', `0${NBSP}$`],
  ])('ord renders %s at divisibility %i with symbol %s as %s', (amount, divisibility, symbol, expected) => {
    expect(formatRunePile({
      amount: amount as string,
      divisibility: divisibility as number,
      symbol: symbol as string | null,
    })).toBe(expected);
  });

  it.each([
    ['1100', 3, '🐕', `1.1${NBSP}🐕`],
    ['100', 2, '⧉', `1${NBSP}⧉`],
  ])('carries a real rune symbol through: %s at divisibility %i with %s', (amount, divisibility, symbol, expected) => {
    // ord's own vectors only ever use `$`, because its symbol is a Rust char.
    // Real runes use symbols outside the BMP, which is where a UTF-16 length
    // assumption would show up.
    expect(formatRunePile({ amount: amount as string, divisibility: divisibility as number, symbol: symbol as string }))
      .toBe(expected);
  });

  it.each([
    ['a letter', 'Z'], ['a digit', '7'], ['a punctuation mark', '@'], ['a sign', '⧉'], ['an emoji', '🐕'], ['a letter of another script', '山'],
  ])('shows %s as the symbol', (_, symbol) => {
    expect([formatRunePile({ amount: '25', divisibility: 0, symbol }), readRuneBalance({ amount: 25, divisibility: 0, symbol })?.symbol]).toEqual([`25${NBSP}${symbol}`, symbol]);
  });

  it.each([
    ['turns the direction of the text', '\u202e'], ['isolates it', '\u2067'], ['marks a direction', '\u200f'], ['has no width', '\u200b'], ['joins', '\u200d'],
    ['is a space', ' '], ['is a wide space', '\u3000'], ['breaks the line', '\n'], ['is a control character', '\u0007'], ['is a blank letter', '\u3164'],
    ['is a blank Braille cell', '\u2800'], ['is a lone accent', '\u0301'], ['is for private use', '\ue000'], ['is half a character', '\ud83d'],
    ['is more than one character', 'ab'], ['is a sentence', ' to your own address'],
  ])('shows ord\'s sign for no symbol where the symbol %s', (_, symbol) => {
    expect([formatRunePile({ amount: '25', divisibility: 0, symbol }), readRuneBalance({ amount: 25, divisibility: 0, symbol })?.symbol]).toEqual([`25${NBSP}¤`, null]);
  });

  it('a rune with no symbol falls back to the currency sign, as ord does', () => {
    expect(formatRunePile({ amount: '25', divisibility: 0 })).toBe(`25${NBSP}¤`);
    expect(formatRunePile({ amount: '25', divisibility: 0, symbol: null })).toBe(`25${NBSP}¤`);
    expect(formatRunePile({ amount: '25', divisibility: 0, symbol: '' })).toBe(`25${NBSP}¤`);
  });

  it('separates with U+00A0 and not an ordinary space, which looks the same in review', () => {
    const rendered = formatRunePile({ amount: '1', divisibility: 0, symbol: '$' });
    expect(rendered).toBe('1\u00A0$');   // non-breaking
    expect(rendered).not.toBe('1\u0020$'); // an ordinary space, which looks identical here
    expect(rendered.charCodeAt(1)).toBe(0x00A0);
  });

  it('carries the amount rules through unchanged', () => {
    expect(formatRunePile({ amount: '340282366920938463463374607431768211455', divisibility: 38, symbol: '¤' }))
      .toBe(`3.40282366920938463463374607431768211455${NBSP}¤`);
    expect(() => formatRunePile({ amount: '0x10', divisibility: 0 })).toThrow('decimal base units');
  });
});

describe('formatRuneAmount: the shapes ord actually emits', () => {
  /**
   * Both captured live from ord.ordpool.space on 2026-09-13 for the same
   * holding, which is the point: ord is not consistent between endpoints.
   *
   *   /output/<outpoint>  "runes":{"ANARCHY":{"amount":12600000,...}}   NUMBER
   *   /address/<addr>     "runes_balances":[["ANARCHY","12600000","⬛"]] STRING
   */
  it('takes the number /output/ emits and the string /address/ emits alike', () => {
    expect(formatRuneAmount(12600000, 0)).toBe('12600000');
    expect(formatRuneAmount('12600000', 0)).toBe('12600000');
    expect(formatRunePile({ amount: 12600000, divisibility: 0, symbol: '⬛' })).toBe('12600000\u00A0⬛');
  });

  it('applies the divisibility rules to a number the same way', () => {
    expect(formatRuneAmount(1100, 3)).toBe('1.1');
    expect(formatRuneAmount(100, 2)).toBe('1');
    expect(formatRuneAmount(6, 3)).toBe('0.006');
  });

  it('refuses a fractional number rather than rounding it into a plausible balance', () => {
    expect(() => formatRuneAmount(1.5, 0)).toThrow('non-negative integer');
    expect(() => formatRuneAmount(-1, 0)).toThrow('non-negative integer');
    expect(() => formatRuneAmount(Number.NaN, 0)).toThrow('non-negative integer');
    expect(() => formatRuneAmount(Number.POSITIVE_INFINITY, 0)).toThrow('non-negative integer');
  });

  it('String(n) is the wrong way to convert a big number, BigInt(n) is the right one', () => {
    // The trap a caller falls into when it coerces before calling.
    expect(String(1e21)).toBe('1e+21');
    expect(() => formatRuneAmount(String(1e21), 0)).toThrow('decimal base units');
    expect(formatRuneAmount(BigInt(1e21), 0)).toBe('1000000000000000000000');
  });
});

describe('readRuneBalance: one entry of ord\'s /output runes map', () => {
  it.each([
    ['a JSON number, as ord sends it', { amount: 100000, divisibility: 2, symbol: '@' }, { amount: '100000', divisibility: 2, symbol: '@' }],
    ['a digit string', { amount: '340282366920938463463374607431768211455', divisibility: 0, symbol: null }, { amount: '340282366920938463463374607431768211455', divisibility: 0, symbol: null }],
    ['a bigint', { amount: 5n, divisibility: 1 }, { amount: '5', divisibility: 1, symbol: null }],
    ['an empty symbol', { amount: 1, divisibility: 0, symbol: '' }, { amount: '1', divisibility: 0, symbol: null }],
  ])('reads %s', (_name, value, expected) => {
    expect(readRuneBalance(value)).toEqual(expected);
  });

  it.each([
    ['a fractional number', { amount: 1.5, divisibility: 0 }],
    ['a negative number', { amount: -1, divisibility: 0 }],
    ['an exponent string', { amount: '1e21', divisibility: 0 }],
    ['a missing divisibility', { amount: 1 }],
    ['a divisibility above 38', { amount: 1, divisibility: 39 }],
    ['a fractional divisibility', { amount: 1, divisibility: 1.5 }],
    ['not an object', 7],
    ['null', null],
  ])('refuses %s', (_name, value) => {
    expect(readRuneBalance(value)).toBeNull();
  });

  it('readRuneBalances keeps the readable entries and is null without a map', () => {
    expect(readRuneBalances({ A: { amount: 1, divisibility: 0 }, B: { amount: 1.5, divisibility: 0 } }))
      .toEqual({ A: { amount: '1', divisibility: 0, symbol: null } });
    expect(readRuneBalances(null)).toBeNull();
    expect(readRuneBalances(undefined)).toBeNull();
  });
});
