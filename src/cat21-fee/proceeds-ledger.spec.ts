/**
 * @test-kind unit
 * Real:   buildProceedsLedger, validateCat21BuyOfferPsbt's result shape, the /core, main and /funding-view barrels
 * Faked:  nothing
 * Proves: the seller's headline is the price alone, the rows are the price then the cat's sats
 *         marked as coming back, the counted rows add up to the headline, and the cat's sats
 *         row is the seller input's value even when output 0 holds a different amount.
 */
import { describe, expect, it } from '@jest/globals';

import * as core from '../core.js';
import * as fundingView from '../funding-view/index.js';
import * as main from '../index.js';
import { buildProceedsLedger } from './proceeds-ledger.js';

describe('buildProceedsLedger', () => {
  const offer = { ok: true as const, pricePaidSats: 21_000, postageSats: 600, sellerInputValueSats: 9_000, buyerAddresses: [] };

  it('heads with the price and lists the price, then the cat’s sats that come back', () => {
    expect(buildProceedsLedger(offer)).toEqual({
      totalSats: 21_000,
      rows: [
        { label: 'Price', sats: 21_000 },
        { label: 'Cat’s sats back to you', sats: 9_000, back: true },
      ],
    });
  });

  it('adds up to the headline over the rows that are not coming back', () => {
    const ledger = buildProceedsLedger({ pricePaidSats: 50_000, sellerInputValueSats: 546 });
    const counted = ledger.rows.filter((row) => !row.back).reduce((sum, row) => sum + row.sats, 0);
    expect([counted, ledger.totalSats]).toEqual([50_000, 50_000]);
  });

  it('reaches the wallet through /core, the sites through the main entry and /funding-view', () => {
    expect([core.buildProceedsLedger, main.buildProceedsLedger, fundingView.buildProceedsLedger])
      .toEqual([buildProceedsLedger, buildProceedsLedger, buildProceedsLedger]);
  });
});
