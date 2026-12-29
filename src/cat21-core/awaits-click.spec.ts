import { describe, expect, it } from '@jest/globals';

import { awaitsClick, retryAsIs } from './awaits-click.js';

describe('awaitsClick', () => {
  it.each([['ready', null], ['parsed', null], ['error', 'wallet-declined']] as const)('%s with %s: the button is offered', (state, failureCode) => {
    expect(awaitsClick({ state, failureCode, canRetryAsIs: false })).toBe(true);
  });

  it.each([
    ['error', 'pair-not-saved', true, true], ['error', 'pair-not-saved', false, false], ['minting', 'pair-not-saved', true, false],
    ['error', 'package-rejected', true, true], ['error', 'package-rejected', false, false],
    ['error', 'preview-failed', true, true], ['error', 'preview-failed', false, false],
    // The field of an earlier try, beside the code of what failed since.
    ['error', 'coins-unavailable', true, false], ['error', 'fee-below-relay-minimum', true, false], ['error', null, true, false],
  ] as const)('%s with %s, canRetryAsIs %s: %s', (state, failureCode, canRetryAsIs, isOffered) => {
    expect(awaitsClick({ state, failureCode, canRetryAsIs })).toBe(isOffered);
  });

  it.each([
    ['idle', null], ['loading-utxos', null], ['invalid', null], ['minting', null], ['transferring', null], ['accepting', null], ['success', null],
    ['error', null], ['error', 'unknown'], ['error', 'broadcast-outcome-unknown'], ['error', 'wallet-left'], ['error', 'outpoint-spent'], ['error', 'wallet-changed-transaction'],
    // A code that outlived its state offers nothing.
    ['minting', 'wallet-declined'], ['success', 'wallet-declined'],
  ] as const)('%s with %s: it is not', (state, failureCode) => {
    expect(awaitsClick({ state, failureCode, canRetryAsIs: false })).toBe(false);
  });
});

describe('retryAsIs', () => {
  it.each([
    'unconfirmed-chain-too-long', 'broadcast-busy', 'not-accepted-yet', 'signature-or-script-refused', 'coin-details-differ',
    'export-not-saved', 'pair-not-saved', 'package-check-unavailable', 'package-not-accepted',
  ])('%s: only when nothing was sent', (failureCode) => {
    expect([true, false].map((nothingSent) => retryAsIs({ failureCode, nothingSent }))).toEqual([true, false]);
  });

  it.each(['fee-below-relay-minimum', 'replacement-fee-too-low', 'fee-above-node-maximum', 'not-standard', 'outpoint-spent', 'wallet-changed-transaction', 'broadcast-outcome-unknown', 'unknown', 'repeat-not-confirmed', 'reveal-pending'])('%s: never', (failureCode) => {
    expect(retryAsIs({ failureCode, nothingSent: true })).toBe(false);
  });

  it.each([
    ['too-long-mempool-chain', true], ['non-final', true], ['min relay fee not met', false], ['too-long-mempool-chain; min relay fee not met', false], ['something else', false], ['', false],
  ])('a pair refused for "%s": %s', (refusedFor, isRetry) => {
    expect(retryAsIs({ failureCode: 'package-rejected', nothingSent: true, refusedFor })).toBe(isRetry);
  });

  it('a refused pair whose reason nobody passes on is no retry', () => {
    expect(retryAsIs({ failureCode: 'package-rejected', nothingSent: true })).toBe(false);
  });
});
