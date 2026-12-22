/**
 * @test-kind unit
 * Real:   insufficientFunds, withInsufficientFunds
 * Faked:  nothing
 * Proves: only coins that may be paid with count as the wallet's bitcoin: a coin that carries assets, or whose
 *         check failed, does not, a coin not checked yet does; the sum reaching the amount exactly is "no single
 *         coin"; a write of the funding status without an answer clears the last one
 */
import { describe, expect, it } from '@jest/globals';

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

it('a write of the funding status without an answer clears the last one; any other write leaves it alone', () => {
  const answer = insufficientFunds({ action: 'mint', candidates: [], requiredSats: 1_000, paymentAddress: 'bc1qpay' });
  expect([
    withInsufficientFunds({ resolvedFundingStatus: 'ready' }),
    withInsufficientFunds({ resolvedFundingStatus: 'insufficient', insufficientFunds: answer }),
    'insufficientFunds' in withInsufficientFunds({ state: 'ready' } as { resolvedFundingStatus?: string }),
  ]).toEqual([{ resolvedFundingStatus: 'ready', insufficientFunds: null }, { resolvedFundingStatus: 'insufficient', insufficientFunds: answer }, false]);
});
