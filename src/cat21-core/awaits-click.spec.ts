import { describe, expect, it } from '@jest/globals';

import { awaitsClick } from './awaits-click.js';

describe('awaitsClick', () => {
  it.each([['ready', null], ['parsed', null], ['error', 'wallet-declined']] as const)('%s with %s: the button is offered', (state, failureCode) => {
    expect(awaitsClick({ state, failureCode })).toBe(true);
  });

  it.each([
    ['idle', null], ['loading-utxos', null], ['invalid', null], ['minting', null], ['transferring', null], ['accepting', null], ['success', null],
    ['error', null], ['error', 'unknown'], ['error', 'broadcast-outcome-unknown'], ['error', 'wallet-left'], ['error', 'outpoint-spent'], ['error', 'wallet-changed-transaction'],
    // A code that outlived its state offers nothing.
    ['minting', 'wallet-declined'], ['success', 'wallet-declined'],
  ] as const)('%s with %s: it is not', (state, failureCode) => {
    expect(awaitsClick({ state, failureCode })).toBe(false);
  });
});
