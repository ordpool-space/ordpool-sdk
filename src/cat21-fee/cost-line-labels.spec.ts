/**
 * @test-kind unit
 * Real:   COST_LINE_LABELS, the /core, main and /funding-view barrels
 * Faked:  nothing
 * Proves: the cost line's lead, toggle and accessible names, word for word, and that
 *         the wallet (/core), the sites (main) and component tests (/funding-view) reach them.
 */
import { describe, expect, it } from '@jest/globals';

import * as core from '../core.js';
import * as fundingView from '../funding-view/index.js';
import * as main from '../index.js';
import { COIN_LIST_TITLE } from './coin-card.js';
import { COST_LINE_LABELS } from './cost-line-labels.js';

describe('COST_LINE_LABELS', () => {
  it('names the lead, the toggle and its accessible name for paying and for receiving, and the coin list\'s link and heading', () => {
    expect(COST_LINE_LABELS).toEqual({
      pay: 'You pay',
      receive: 'You receive',
      details: 'Details',
      payDetailsAria: 'Cost details',
      receiveDetailsAria: 'Proceeds details',
      changeCoin: 'Change',
      payFromHeading: 'Pay from',
    });
  });

  it('is the source of COIN_LIST_TITLE, the deprecated name of the coin list heading', () => {
    expect([COIN_LIST_TITLE, core.COIN_LIST_TITLE]).toEqual([COST_LINE_LABELS.payFromHeading, 'Pay from']);
  });

  it('reaches the wallet through /core, the sites through the main entry and /funding-view', () => {
    expect([core.COST_LINE_LABELS.receive, main.COST_LINE_LABELS.pay, fundingView.COST_LINE_LABELS.details])
      .toEqual(['You receive', 'You pay', 'Details']);
  });
});
