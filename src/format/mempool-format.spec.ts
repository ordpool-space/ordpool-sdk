import { describe, expect, it } from '@jest/globals';

import {
  formatBitcoinAmount,
  formatCount,
  formatInSats,
  formatSatAmount,
  satAmountParts,
  formatSats,
  formatSatsWithUsd,
  formatSatsWithFiat,
  groupAddressForVerification,
  addressVerificationChunks,
  keepNumbersOnOneLine, NBSP, formatFiatAmount } from './mempool-format.js';

describe('formatBitcoinAmount', () => {
  it.each([
    ['0', '0.00000000\u00a0BTC'],
    [0.00000001, '0.00000001\u00a0BTC'],
    ['0.00299046', '0.00299046\u00a0BTC'],
    [0.00299046, '0.00299046\u00a0BTC'],
    [4.68402609, '4.68402609\u00a0BTC'],
    [999.99999999, '999.99999999\u00a0BTC'],
    [1000, '1\u00a0000.00000000\u00a0BTC'],
    ['1234.5', '1\u00a0234.50000000\u00a0BTC'],
    [21_000_000, '21\u00a0000\u00a0000.00000000\u00a0BTC'],
  ])('%s: eight decimals without gaps, a grouped whole part, and the unit', (btc, shown) => {
    expect(formatBitcoinAmount(btc)).toBe(shown);
  });

  it.each([[NaN], ['abc'], [Infinity], [-Infinity], ['Infinity']])('%s is refused, never shown as an amount', (btc) => {
    expect(() => formatBitcoinAmount(btc)).toThrow(new RangeError(`formatBitcoinAmount: not an amount: ${btc}`));
  });
});

describe('formatSatAmount', () => {
  it.each([
    [0, '0\u00a0sats'],
    [1, '1\u00a0sats'],
    [999, '999\u00a0sats'],
    [1_000, '1\u00a0000\u00a0sats'],
    [999_999, '999\u00a0999\u00a0sats'],
    [999_999n, '999\u00a0999\u00a0sats'],
    [-999_999, '-999\u00a0999\u00a0sats'],
  ])('%s is below 0.01 BTC: grouped, and always "sats"', (sats, shown) => {
    expect(formatSatAmount(sats)).toBe(shown);
  });

  it.each([
    [1_000_000, '0.01000000\u00a0BTC'],
    [1_000_000n, '0.01000000\u00a0BTC'],
    [1_000_001, '0.01000001\u00a0BTC'],
    [468_402_609, '4.68402609\u00a0BTC'],
    [2_100_000_000, '21.00000000\u00a0BTC'],
    [2_100_000_000_000_000n, '21\u00a0000\u00a0000.00000000\u00a0BTC'],
    [-1_000_000, '-0.01000000\u00a0BTC'],
    [-468_402_609n, '-4.68402609\u00a0BTC'],
    [9_007_199_254_740_993n, '90\u00a0071\u00a0992.54740993\u00a0BTC'], // 2^53 + 1, which no number holds
  ])('%s is 0.01 BTC or more: in bitcoin, eight decimals, every sat of it', (sats, shown) => {
    expect(formatSatAmount(sats)).toBe(shown);
  });
});

describe('satAmountParts', () => {
  it.each([
    [0, { amount: '0', unit: 'sats' }],
    [999_999, { amount: '999\u00a0999', unit: 'sats' }],
    [1_000_000, { amount: '0.01000000', unit: 'BTC' }],
    [-468_402_609n, { amount: '-4.68402609', unit: 'BTC' }],
    [2_100_000_000_000_000n, { amount: '21\u00a0000\u00a0000.00000000', unit: 'BTC' }],
  ])('%s: the number and its unit', (sats, parts) => {
    expect(satAmountParts(sats)).toEqual(parts);
  });
});

describe('formatInSats', () => {
  it.each([
    [0, '0\u00a0sats'],
    [546, '546\u00a0sats'],
    [468_402_609, '468\u00a0402\u00a0609\u00a0sats'],
    [2_100_000_000, '2\u00a0100\u00a0000\u00a0000\u00a0sats'],
    [2_100_000_000_000_000n, '2\u00a0100\u00a0000\u00a0000\u00a0000\u00a0000\u00a0sats'],
  ])('%s stays in sats, grouped', (sats, shown) => {
    expect(formatInSats(sats)).toBe(shown);
  });
});

describe('formatCount', () => {
  it.each([[0, '0'], [999, '999'], [63_786, '63\u00a0786'], [1_000_000n, '1\u00a0000\u00a0000']])('%s is grouped as an amount is', (n, shown) => {
    expect(formatCount(n)).toBe(shown);
  });
});

describe('formatSats', () => {
  it('groups in threes with a space', () => {
    expect(formatSats(1234567)).toBe('1\u00a0234\u00a0567');
    expect(formatSats(546)).toBe('546');
    expect(formatSats(21000)).toBe('21\u00a0000');
  });

  it('never emits a separator a reader could take for a decimal point', () => {
    for (const n of [1000, 21000, 1234567, 299046]) {
      expect(formatSats(n)).not.toContain('.');
      expect(formatSats(n)).not.toContain(',');
    }
  });

  it('is the same on every machine, because the locale is not consulted', () => {
    // The defect this exists to prevent: 21000 rendering as "21.000" and
    // being read as twenty-one on a spending prompt.
    expect(formatSats(21000)).toBe('21\u00a0000');
    expect(formatSats(21000)).not.toBe('21.000');
  });

  it('handles bigint and negatives', () => {
    expect(formatSats(1234567n)).toBe('1\u00a0234\u00a0567');
    expect(formatSats(-1234567)).toBe('-1\u00a0234\u00a0567');
  });
});

describe('formatSatsWithUsd', () => {
  it('appends the current-USD equivalent for a real amount', () => {
    // 3000 sat = 0.00003 BTC; at $65 000/BTC that is exactly $1.95.
    expect(formatSatsWithUsd(3000, 65000)).toBe('3\u00a0000\u00a0sats ($1.95)');
  });

  it('drops the USD suffix entirely when there is no live price', () => {
    // null = regtest / failed fetch / cold-start sentinel. The sat count is
    // still honest, so it stands alone rather than showing a fake $0.
    expect(formatSatsWithUsd(3000, null)).toBe('3\u00a0000\u00a0sats');
  });

  it('shows a real $0.00 for zero sats, not the sub-cent bucket', () => {
    expect(formatSatsWithUsd(0, 65000)).toBe('0\u00a0sats ($0.00)');
  });

  it('uses the <$0.01 bucket only for a positive value under a cent', () => {
    // 10 sat = 1e-7 BTC; at $65 000 that is $0.0065, under a cent.
    expect(formatSatsWithUsd(10, 65000)).toBe('10\u00a0sats (<$0.01)');
    // 16 sat = $0.0104 — over a cent, so it rounds to a cent.
    expect(formatSatsWithUsd(16, 65000)).toBe('16\u00a0sats ($0.01)');
  });

  it('groups the dollar figure in thousands', () => {
    // 1 BTC at $100 000 -> $100,000.00, comma-grouped (en-US).
    expect(formatSatsWithUsd(100_000_000, 100_000)).toBe('1.00000000\u00a0BTC ($100,000.00)');
  });

  it.each([
    [999_999, 65_000, '999\u00a0999\u00a0sats ($650.00)'],
    [1_000_000, 65_000, '0.01000000\u00a0BTC ($650.00)'],
    [999_999, null, '999\u00a0999\u00a0sats'],
    [1_000_000, null, '0.01000000\u00a0BTC'],
  ])('%s sats at %s: the unit switches at 0.01 BTC, with and without a rate', (sats, rate, shown) => {
    expect(formatSatsWithUsd(sats, rate)).toBe(shown);
  });

  it('accepts bigint sats identically to number', () => {
    expect(formatSatsWithUsd(3000n, 65000)).toBe(formatSatsWithUsd(3000, 65000));
  });
});

describe('groupAddressForVerification', () => {
  const address = 'bc1putuzj9lyfcm8fef9jpy85nmh33cxuq9u6wyuk536t9kemdk37yjqmkc0pg';

  it('groups in fours so a reader can compare chunk by chunk', () => {
    expect(groupAddressForVerification(address).split(' ')[0]).toBe('bc1p');
    expect(groupAddressForVerification(address).split(' ')[1]).toBe('utuz');
  });

  it('is reversible, because the signer must receive the original bytes', () => {
    expect(groupAddressForVerification(address).split(' ').join('')).toBe(address);
  });

  it('never drops or reorders a character, at any length', () => {
    for (const len of [1, 4, 5, 62, 63]) {
      const value = 'a'.repeat(len - 1) + 'z';
      expect(groupAddressForVerification(value).replace(/ /g, '')).toBe(value);
    }
  });
});

describe('addressVerificationChunks', () => {
  const address = 'bc1putuzj9lyfcm8fef9jpy85nmh33cxuq9u6wyuk536t9kemdk37yjqmkc0pg';

  it('groups in fours, same as the string form', () => {
    expect(addressVerificationChunks(address).slice(0, 2)).toEqual(['bc1p', 'utuz']);
  });

  it('carries NO whitespace, so a dragged selection yields a pasteable address', () => {
    // The whole reason this exists next to groupAddressForVerification: the
    // gaps are drawn in CSS, so what the reader selects is what their wallet
    // accepts. A space here would put the footgun straight back.
    for (const chunk of addressVerificationChunks(address)) {
      expect(chunk).not.toMatch(/\s/);
    }
    expect(addressVerificationChunks(address).join('')).toBe(address);
  });

  it('never drops or reorders a character, at any length', () => {
    for (const len of [1, 4, 5, 62, 63]) {
      const value = 'a'.repeat(len - 1) + 'z';
      expect(addressVerificationChunks(value).join('')).toBe(value);
    }
  });

  it('is empty for an empty address rather than yielding one empty chunk', () => {
    expect(addressVerificationChunks('')).toEqual([]);
  });
});

describe('formatSatsWithFiat', () => {
  /**
   * The rates are a real `/api/v1/prices` payload from api.ordpool.space
   * (2026-09-14), which is the endpoint all three family sites read and which
   * already serves seven currencies while the callers only ever read USD.
   */
  const LIVE = { USD: 77603, EUR: 67078, GBP: 57489, CAD: 107728, CHF: 63516, AUD: 108624, JPY: 11962841 };

  it('is byte-identical to formatSatsWithUsd for USD, which now delegates to it', () => {
    for (const sats of [0, 1, 10, 3000, 546, 100_000_000, 21_000_000]) {
      expect(formatSatsWithFiat(sats, LIVE.USD, { currency: 'USD' })).toBe(formatSatsWithUsd(sats, LIVE.USD));
    }
    expect(formatSatsWithFiat(3000, null, { currency: 'USD' })).toBe(formatSatsWithUsd(3000, null));
  });

  it('uses each currency\'s own symbol rather than assuming a dollar sign', () => {
    expect(formatSatsWithFiat(100_000_000, LIVE.EUR, { currency: 'EUR' })).toContain('€');
    expect(formatSatsWithFiat(100_000_000, LIVE.GBP, { currency: 'GBP' })).toContain('£');
    // A$ and CA$ are not $; a site showing "$" for AUD would be stating a
    // different amount of money.
    expect(formatSatsWithFiat(100_000_000, LIVE.AUD, { currency: 'AUD' })).toContain('A$');
    expect(formatSatsWithFiat(100_000_000, LIVE.CAD, { currency: 'CAD' })).toContain('CA$');
    expect(formatSatsWithFiat(100_000_000, LIVE.CHF, { currency: 'CHF' })).toContain('CHF');
  });

  it('gives a currency with no minor unit no decimal places', () => {
    // JPY has none. Two decimals here would be wrong by two orders of magnitude.
    expect(formatSatsWithFiat(3000, LIVE.JPY, { currency: 'JPY' })).toBe('3\u00a0000\u00a0sats (¥359)');
    expect(formatSatsWithFiat(0, LIVE.JPY, { currency: 'JPY' })).toBe('0\u00a0sats (¥0)');
  });

  it('sets the "less than" bucket from the currency\'s smallest unit, not from a hardcoded cent', () => {
    // 1 sat is a fraction of a cent, and also a fraction of a yen.
    expect(formatSatsWithFiat(1, LIVE.USD, { currency: 'USD' })).toBe('1\u00a0sats (<$0.01)');
    expect(formatSatsWithFiat(1, LIVE.EUR, { currency: 'EUR' })).toBe('1\u00a0sats (<€0.01)');
    expect(formatSatsWithFiat(1, LIVE.JPY, { currency: 'JPY' })).toBe('1\u00a0sats (<¥1)');
    // 10 sat IS more than a yen at this rate, so it is a real figure.
    expect(formatSatsWithFiat(10, LIVE.JPY, { currency: 'JPY' })).toBe('10\u00a0sats (¥1)');
  });

  it('drops the suffix entirely when there is no rate', () => {
    for (const c of ['USD', 'EUR', 'JPY']) {
      expect(formatSatsWithFiat(3000, null, { currency: c })).toBe('3\u00a0000\u00a0sats');
    }
  });

  it('takes a locale, and leaves the amount beside it alone', () => {
    const de = formatSatsWithFiat(100_000_000, LIVE.EUR, { currency: 'EUR', locale: 'de-DE' });
    expect(de.startsWith('1.00000000\u00a0BTC (')).toBe(true); // a point in every locale
    expect(formatSatsWithFiat(100_000, LIVE.EUR, { currency: 'EUR', locale: 'de-DE' }).startsWith('100\u00a0000\u00a0sats (')).toBe(true); // sats grouped the family way
    expect(de).toContain('€');
  });

  it('refuses a code Intl does not recognise rather than printing it as a symbol', () => {
    expect(() => formatSatsWithFiat(1000, 65000, { currency: 'NOPE' })).toThrow('not a currency code');
    expect(() => formatSatsWithFiat(1000, 65000, { currency: '' })).toThrow('not a currency code');
  });
});

describe('formatFiatAmount', () => {
  it.each([
    [5_800, 65_000, 'USD', '$3.77'],
    [10, 65_000, 'USD', '<$0.01'],
    [0, 65_000, 'USD', '$0.00'],
    [16, 65_000, 'USD', '$0.01'],
    [3_000, 11_962_841, 'JPY', '¥359'],
    [1, 11_962_841, 'JPY', '<¥1'],
    [3_000, 60_000, 'EUR', '€1.80'],
  ])('%p sat at %p per BTC in %s: %p', (sats, rate, currency, expected) => {
    expect(formatFiatAmount(sats, rate, { currency })).toBe(expected);
  });

  it('null without a rate', () => {
    expect(formatFiatAmount(5_800, null, { currency: 'USD' })).toBeNull();
  });

  it.each([
    ['de-CH', 'CHF', 'CHF\u00a03.77'],
    ['fr-FR', 'EUR', '3,77\u00a0€'],
  ])('%s %s: the space Intl puts between code and amount is U+00A0', (locale, currency, expected) => {
    expect(formatFiatAmount(5_800, 65_000, { currency, locale })).toBe(expected);
  });

  it('is the fiat half of formatSatsWithFiat and formatSatsWithUsd', () => {
    expect(formatSatsWithFiat(5_800, 65_000, { currency: 'EUR' })).toBe(`5\u00a0800\u00a0sats (${formatFiatAmount(5_800, 65_000, { currency: 'EUR' })})`);
    expect(formatSatsWithUsd(5_800, 65_000)).toBe('5\u00a0800\u00a0sats ($3.77)');
  });
});

describe('keepNumbersOnOneLine', () => {
  it.each([
    ['over 400\u00a0000 weight units', 'over\u00a0400\u00a0000\u00a0weight units'],
    ['Inscription 2 has no sat chosen.', 'Inscription\u00a02\u00a0has no sat chosen.'],
    ['A postage of 300 sats is below the 330-sat minimum', 'A postage of\u00a0300\u00a0sats is below the\u00a0330-sat minimum'],
    ['I know that Rune UNCOMMON•GOODS 1000.5\u00a0⧉ goes to 2 outputs', 'I know that Rune UNCOMMON•GOODS 1000.5\u00a0⧉ goes to\u00a02\u00a0outputs'],
    ['No number here.', 'No number here.'],
  ])('%p', (input, expected) => {
    expect(keepNumbersOnOneLine(input)).toBe(expected);
  });

  it('NBSP is U+00A0', () => {
    expect(NBSP).toBe('\u00a0');
  });
});
