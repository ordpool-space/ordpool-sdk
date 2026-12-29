/**
 * @test-kind unit
 * Real:   currentRate, sentenceWithFiat, the recorded answer of api.ordpool.space
 * Faked:  the current time
 * Proves: a rate counts for exactly three hours after the backend read it and as long before it, and an answer
 *         without a price, without a sensible time or without anything is no rate
 */
import { describe, expect, it } from '@jest/globals';

import { ordpoolPricesFixture } from '../../e2e/regtest/ordpool-prices-fixture.js';
import { amountSentence, sentenceWithFiat } from './amount-sentence.js';
import { currentRate, RATE_TOO_OLD_MS } from './bitcoin-rate.js';

const prices = ordpoolPricesFixture().body;
const READ_AT = prices.time * 1000;
const THREE_HOURS = 10_800_000;

describe('currentRate', () => {
  it.each(['USD', 'EUR', 'JPY'] as const)('reads %s and how long it counts from the answer of the backend', (currency) => {
    expect(currentRate(prices, currency, READ_AT)).toEqual({ rate: prices[currency], currency, countsUntil: READ_AT + THREE_HOURS });
  });

  it('counts for three hours and not a millisecond longer', () => {
    expect(RATE_TOO_OLD_MS).toBe(THREE_HOURS);
    expect(currentRate(prices, 'USD', READ_AT + THREE_HOURS)?.rate).toBe(prices.USD);
    expect(currentRate(prices, 'USD', READ_AT + THREE_HOURS + 1)).toBeNull();
  });

  it('counts when the clock of the visitor is up to three hours behind the server, and not a millisecond more', () => {
    expect(currentRate(prices, 'USD', READ_AT - THREE_HOURS)).toEqual({ rate: prices.USD, currency: 'USD', countsUntil: READ_AT + THREE_HOURS });
    expect(currentRate(prices, 'USD', READ_AT - THREE_HOURS - 1)).toBeNull();
  });

  it.each<[string, unknown]>([
    ['no answer', null],
    ['nothing asked yet', undefined],
    ['a text', 'busy'],
    ['an empty answer', {}],
    ['a backend that has read no price yet', { ...prices, USD: -1 }],
    ['a price of 0', { ...prices, USD: 0 }],
    ['a price as a text', { ...prices, USD: String(prices.USD) }],
    ['a price that is no number', { ...prices, USD: NaN }],
    ['another currency only', { time: prices.time, EUR: prices.EUR }],
    ['no time', { USD: prices.USD }],
    ['a time in milliseconds', { ...prices, time: READ_AT }],
    ['a time of 0', { ...prices, time: 0 }],
    ['a time that is no number', { ...prices, time: NaN }],
  ])('%s is no rate', (_name, answer) => {
    expect(currentRate(answer, 'USD', READ_AT)).toBeNull();
  });

  it('goes into a sentence as it is', () => {
    const parts = amountSentence`Send ${{ sats: 100_000_000 }}.`;
    expect(sentenceWithFiat(parts, currentRate({ time: 1, USD: 65_000 }, 'USD', 1_000))).toBe('Send 1.00000000\u00a0BTC\u00a0($65,000.00).');
  });
});
