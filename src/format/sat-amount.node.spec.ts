/**
 * @test-kind unit
 * Real:   isSatAmount and every function that writes an amount of sats
 * Faked:  nothing
 * Proves: what counts as an amount of sats, and that anything that is no whole number is refused, never shown
 */
import { describe, expect, it } from '@jest/globals';

import { formatCount, formatFiatAmount, formatInSats, formatSatAmount, formatSats, formatSatsWithFiat, formatSatsWithUsd, isSatAmount, satAmountParts } from './mempool-format.js';

it.each<[unknown, boolean]>([
  [0, true], [1, true], [Number.MAX_SAFE_INTEGER, true], [0n, true], [2_100_000_000_000_000n, true],
  [-1, false], [-1n, false], [1.5, false], [NaN, false], [Infinity, false], [Number.MAX_SAFE_INTEGER + 1, false],
  ['1000', false], ['', false], [null, false], [undefined, false], [{}, false], [true, false],
])('isSatAmount(%p) is %p', (value, is) => {
  expect(isSatAmount(value)).toBe(is);
});

const WRITERS: Array<[string, (sats: number) => unknown]> = [
  ['formatSats', formatSats], ['formatCount', formatCount], ['formatSatAmount', formatSatAmount], ['formatInSats', formatInSats], ['satAmountParts', satAmountParts],
  ['formatFiatAmount', (s) => formatFiatAmount(s, 65_000, { currency: 'USD' })],
  ['formatFiatAmount without a rate', (s) => formatFiatAmount(s, null, { currency: 'USD' })],
  ['formatSatsWithFiat', (s) => formatSatsWithFiat(s, 65_000, { currency: 'EUR' })],
  ['formatSatsWithUsd', (s) => formatSatsWithUsd(s, 65_000)],
];
describe.each(WRITERS)('%s', (_name, write) => {
  it.each([[NaN], [Infinity], [1.5], [Number.MAX_SAFE_INTEGER + 1], [undefined], [null], ['1000']])('refuses %p', (value) => {
    expect(() => write(value as number)).toThrow(RangeError);
  });
});

it('a negative whole number, a difference, is shown with its sign', () => {
  expect([formatSats(-1_234), formatSats(-1_234n)]).toEqual(['-1\u00a0234', '-1\u00a0234']);
});
