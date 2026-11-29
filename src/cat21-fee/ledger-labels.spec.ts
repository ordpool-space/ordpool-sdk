/**
 * @test-kind unit
 * Real:   LEDGER_LABELS, the /core and main barrels
 * Faked:  nothing
 * Proves: every ledger row label, word for word, and the new-asset row for each kind.
 */
import { describe, expect, it } from '@jest/globals';

import * as core from '../core.js';
import * as main from '../index.js';
import { LEDGER_LABELS } from './ledger-labels.js';

describe('LEDGER_LABELS', () => {
  it('names each ledger row', () => {
    expect({
      networkFee: LEDGER_LABELS.networkFee,
      commit: LEDGER_LABELS.commit,
      reveal: LEDGER_LABELS.reveal,
      newAsset: (['cat', 'inscription', 'cube'] as const).map(LEDGER_LABELS.newAsset),
      change: LEDGER_LABELS.change,
      leftoverToMiners: LEDGER_LABELS.leftoverToMiners,
      paidFrom: LEDGER_LABELS.paidFrom,
    }).toEqual({
      networkFee: 'Network fee',
      commit: 'Commit',
      reveal: 'Reveal',
      newAsset: ['Your new cat', 'Your new inscription', 'Your new cube'],
      change: 'Change back to you',
      leftoverToMiners: 'Leftover to the miners',
      paidFrom: 'Paid from',
    });
  });

  it('reaches the wallet through /core and the sites through the main entry', () => {
    expect([core.LEDGER_LABELS, main.LEDGER_LABELS]).toEqual([LEDGER_LABELS, LEDGER_LABELS]);
    expect([core.LEDGER_LABELS.change, main.LEDGER_LABELS.change]).toEqual(['Change back to you', 'Change back to you']);
  });
});
