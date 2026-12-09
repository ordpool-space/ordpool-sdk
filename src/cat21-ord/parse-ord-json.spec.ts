/**
 * Covers:  parseOrdJson
 * Faked:   nothing; inputs are ord answer shapes (captured cat21-ord bodies,
 *          and the u128 fields ord serialises as bare numbers per
 *          `crates/ordinals/src/terms.rs:5-6`, `pile.rs:5`)
 * Proves:  integers outside the safe range keep every digit as bigint, and
 *          everything else parses exactly as JSON.parse
 */
import { describe, expect, it } from '@jest/globals';

import { cat21OrdCatInscriptionFixture, cat21OrdOutputWithCatFixture } from './cats-at-output.fixtures.js';
import { parseOrdJson } from './parse-ord-json.js';
import { formatRunePile, readRuneBalance } from '../cat21-mint/rune-amount.js';

/** u128::MAX, UNCOMMON•GOODS' cap and premine-free supply bound on ord's `/rune/1:0`. */
const U128_MAX = '340282366920938463463374607431768211455';

describe('parseOrdJson', () => {
  it('keeps a u128 terms.cap exactly, where JSON.parse rounds it', () => {
    const body = `{"entry":{"terms":{"amount":1,"cap":${U128_MAX},"height":[840000,1050000],"offset":[null,null]}}}`;
    const parsed = parseOrdJson(body) as { entry: { terms: { cap: bigint; amount: number } } };
    expect(parsed.entry.terms.cap).toBe(BigInt(U128_MAX));
    expect(parsed.entry.terms.amount).toBe(1);
    expect(String((JSON.parse(body) as typeof parsed).entry.terms.cap)).not.toBe(U128_MAX);
  });

  it('hands a large pile amount to readRuneBalance and formatRunePile without loss', () => {
    const pile = parseOrdJson(`{"amount":${U128_MAX},"divisibility":0,"symbol":"⧉"}`) as { amount: bigint; divisibility: number; symbol: string };
    expect(readRuneBalance(pile)?.amount).toBe(U128_MAX);
    expect(pile.amount).toBe(BigInt(U128_MAX));
    expect(formatRunePile(pile)).toBe(`${U128_MAX}\u00a0⧉`);
  });

  it.each([
    ['the safe-range edge', String(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER],
    ['one above it', '9007199254740992', 9007199254740992n],
    ['the negative edge', String(Number.MIN_SAFE_INTEGER), Number.MIN_SAFE_INTEGER],
    ['one below it', '-9007199254740992', -9007199254740992n],
    ['a fraction', '0.27', 0.27],
    ['an exponent', '1e21', 1e21],
  ])('%s: %s', (_name, literal, expected) => {
    expect(parseOrdJson(literal)).toBe(expected);
  });

  it.each([
    ['the captured cat21-ord /output', cat21OrdOutputWithCatFixture],
    ['the captured cat21-ord /inscription', cat21OrdCatInscriptionFixture],
  ])('parses %s exactly as JSON.parse', (_name, fixture) => {
    const text = JSON.stringify(fixture, null, 2);
    expect(parseOrdJson(text)).toEqual(JSON.parse(text));
  });

  it('leaves digits inside strings and escapes as JSON.parse does', () => {
    const text = '{"id":"98316dcb21daaa221865208fe0323616ee6dd84e6020b78bc6908e914ac03892i0","n":"340282366920938463463374607431768211455","esc":"a\\"b\\\\c\\u00e9"}';
    expect(parseOrdJson(text)).toEqual(JSON.parse(text));
  });

  it('keeps a __proto__ key as an own key, as JSON.parse does', () => {
    const parsed = parseOrdJson('{"__proto__":{"x":1}}') as Record<string, unknown>;
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
    expect(Object.keys(parsed)).toEqual(['__proto__']);
  });

  it.each(['{"a":1', '[1,2', '{"a":1} x', '01', '"open', 'tru'])('refuses malformed JSON: %s', (text) => {
    expect(() => parseOrdJson(text)).toThrow(SyntaxError);
  });
});
