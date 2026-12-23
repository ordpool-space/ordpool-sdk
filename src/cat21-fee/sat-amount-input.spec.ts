/**
 * @test-kind unit
 * Real:   parseSatAmountInput, formatSats
 * Faked:  nothing
 * Proves: an amount field takes digits with ordinary and no-break spaces and nothing else: no comma, no point, no
 *         sign, no exponent, no digits of another script, no invisible character, no line break, no more than 21 000 000 BTC
 */
import { describe, expect, it } from '@jest/globals';

import { formatSats } from '../format/mempool-format.js';
import { parseSatAmountInput, SAT_AMOUNT_INPUT_ERROR } from './sat-amount-input.js';

describe('parseSatAmountInput', () => {
  it.each([
    ['21000', 21_000],
    ['21 000', 21_000],
    ['21\u00a0000', 21_000],
    [' 21 000 ', 21_000],
    ['2 1 0 0 0', 21_000],
    ['021', 21],
    ['0', 0],
    ['2100000000000000', 2_100_000_000_000_000],
  ])('%j is %d sats', (raw, sats) => {
    expect(parseSatAmountInput(raw)).toEqual({ kind: 'amount', sats });
  });

  it.each([[''], [' '], ['\u00a0 ']])('%j is empty, neither an amount nor a mistake', (raw) => {
    expect(parseSatAmountInput(raw)).toEqual({ kind: 'empty' });
  });

  it.each([
    ['a comma', '21,000'],
    ['a point', '21.000'],
    ['both', '1,234.5'],
    ['a minus', '-21000'],
    ['a plus', '+21000'],
    ['an exponent', '1e6'],
    ['hexadecimal', '0x10'],
    ['an underscore', '21_000'],
    ['an apostrophe', '21\'000'],
    ['the unit', '21 000 sats'],
    ['letters', 'abc'],
    ['Infinity', 'Infinity'],
    ['Arabic digits', '\u0662\u0661'],
    ['fullwidth digits', '\uff12\uff11'],
    ['a zero-width space', '21\u200b000'],
    ['a leading byte order mark', '\ufeff21000'],
    ['a direction mark', '\u200e21000'],
    ['a thin space', '21\u2009000'],
    ['a narrow no-break space', '21\u202f000'],
    ['a tab', '21\t000'],
    ['a line break inside', '21\n000'],
    ['a line break at the end', '21000\n'],
    ['one sat more than there can be', '2100000000000001'],
    ['more digits than a number holds', '9'.repeat(400)],
  ])('%s is refused with the sentence for the page: %j', (_, raw) => {
    expect(parseSatAmountInput(raw)).toEqual({ kind: 'invalid', message: 'Enter whole sats without a comma or a point, for example 21\u00a0000.' });
  });

  it.each([0, 546, 21_000, 1_234_567, 2_100_000_000_000_000])('reads back what formatSats writes: %d', (sats) => {
    expect(parseSatAmountInput(formatSats(sats))).toEqual({ kind: 'amount', sats });
  });

  it('exports the sentence it answers with', () => {
    expect(parseSatAmountInput('x')).toEqual({ kind: 'invalid', message: SAT_AMOUNT_INPUT_ERROR });
  });
});
