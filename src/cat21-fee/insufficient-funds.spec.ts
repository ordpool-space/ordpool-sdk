/**
 * @test-kind unit
 * Real:   insufficientFunds, withInsufficientFunds, sentenceWithFiat
 * Faked:  nothing
 * Proves: only coins that may be paid with count as the wallet's bitcoin: a coin that carries assets, or whose
 *         check failed, does not, a coin not checked yet does; the sum reaching the amount exactly is "no single
 *         coin"; a write of the funding status without an answer clears the last one; each sentence takes the value of
 *         its amount and is `userMessage` without a rate
 */
import { describe, expect, it } from '@jest/globals';

import { sentenceWithFiat } from '../format/amount-sentence.js';
import { insufficientFunds, withInsufficientFunds } from './insufficient-funds.js';
import type { AnnotatedFundingUtxo } from './funding-safety.js';

type Coin = Pick<AnnotatedFundingUtxo, 'value' | 'bucket'>;
const kindOf = (...candidates: Coin[]) =>
  insufficientFunds({ action: 'mint', candidates, requiredSats: 1_000, paymentAddress: 'bc1qpay' }).kind;

describe('which coins count', () => {
  it.each(['assets', 'failed'] as const)('a coin with bucket %s is not money to pay with', (bucket) => {
    expect({ alone: kindOf({ value: 900, bucket }), beside: kindOf({ value: 900, bucket }, { value: 900, bucket: 'clean' }) })
      .toEqual({ alone: 'no-coins', beside: 'too-little' });
  });

  it.each(['clean', 'unscanned', 'scanning'] as const)('a coin with bucket %s counts', (bucket) => {
    expect({ alone: kindOf({ value: 900, bucket }), beside: kindOf({ value: 900, bucket }, { value: 900, bucket: 'clean' }) })
      .toEqual({ alone: 'too-little', beside: 'no-single-coin' });
  });

  it('coins that add up to exactly the amount are enough, only not in one coin', () => {
    expect([kindOf({ value: 500, bucket: 'clean' }, { value: 500, bucket: 'clean' }), kindOf({ value: 500, bucket: 'clean' }, { value: 499, bucket: 'clean' })])
      .toEqual(['no-single-coin', 'too-little']);
  });
});

describe('the sentence with the value of the amount', () => {
  const nbsp = (text: string) => text.replaceAll('_', '\u00a0');
  it.each<[string, Coin[], number | null, string]>([
    ['no-coins', [], 21_000, 'There is no bitcoin in your wallet to pay with. Send at least 21_000_sats_($13.65) to bc1q0 to continue.'],
    ['no-coins', [], null, 'There is no bitcoin in your wallet to pay with. Send bitcoin to bc1q0 to continue.'],
    ['too-little', [{ value: 900, bucket: 'clean' }], 21_000, 'There is not enough bitcoin in your wallet to pay for this mint at this fee rate. Send at least 21_000_sats_($13.65) to bc1q0, or lower the fee rate.'],
    ['no-single-coin', [{ value: 11_000, bucket: 'clean' }, { value: 11_000, bucket: 'clean' }], 21_000,
      'No single coin in your wallet is large enough to pay for this mint at this fee rate. Send at least 21_000_sats_($13.65) to bc1q0 in one payment, or lower the fee rate.'],
  ])('%s, %#', (kind, candidates, requiredSats, withValue) => {
    const answer = insufficientFunds({ action: 'mint', candidates, requiredSats, paymentAddress: 'bc1q0' });
    expect([answer.kind, sentenceWithFiat(answer.userMessageParts, { rate: 65_000, currency: 'USD' }), sentenceWithFiat(answer.userMessageParts, null), answer.userMessage])
      .toEqual([kind, nbsp(withValue), answer.userMessage, nbsp(withValue.replace('_($13.65)', ''))]);
  });
});

it('a write of the funding status without an answer clears the last one; any other write leaves it alone', () => {
  const answer = insufficientFunds({ action: 'mint', candidates: [], requiredSats: 1_000, paymentAddress: 'bc1qpay' });
  expect([
    withInsufficientFunds({ resolvedFundingStatus: 'ready' }, null),
    withInsufficientFunds({ resolvedFundingStatus: 'insufficient', insufficientFunds: answer }, null),
    'insufficientFunds' in withInsufficientFunds({ state: 'ready' } as { resolvedFundingStatus?: string }, null),
  ]).toEqual([{ resolvedFundingStatus: 'ready', insufficientFunds: null }, { resolvedFundingStatus: 'insufficient', insufficientFunds: answer }, false]);
});
