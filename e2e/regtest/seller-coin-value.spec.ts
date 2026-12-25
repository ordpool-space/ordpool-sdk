/**
 * @test-kind chain
 * Real:   the accept-bid orchestrator, the coin read against stock ord and cat21-ord, the watch-only signer, bitcoind, electrs
 * Faked:  the buyer and the person at the wallet, who sign with throwaway keys
 * Proves: a bid is accepted at the value the ords name for the seller's coin, and one that states another value is
 *         refused before the wallet is asked, for a coin at a legacy and at a native segwit address
 */
import { beforeAll, describe, expect, it } from '@jest/globals';

import {
  getUtxos, mineBlocks, waitForCatAtAddress, waitForElectrsSync, waitForOrdReady, waitForOrdStockReady, waitForOrdStockSync, waitForOrdSync,
} from './regtest-helpers';
import { catUtxoContent, P2PKH, P2WPKH, PRICE_SATS, sellerAndBuyer, VALUE_SATS } from './seller-and-buyer';

describe('the value of the seller\'s coin', () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  it.each([['P2PKH', P2PKH], ['P2WPKH', P2WPKH]] as const)('%s: a bid that states another value is refused, the wallet is not asked and the cat stays', async (_kind, coinAt) => {
    const { cat, signedBid, pageWith } = await sellerAndBuyer(coinAt);
    const { o, read } = await pageWith(signedBid({ stated: 546 }));
    let asked = 0;
    await expect(o.acceptBid(async () => { asked++; throw new Error('handed out'); })).rejects.toThrow('No validated bid to accept');
    const still = await catUtxoContent.inspectCatUtxo(`${cat.txid}:${cat.vout}`);
    expect({ state: read.state, code: read.failureCode, preview: read.preview, asked, still: { spent: still.spent, valueSats: still.valueSats } }).toEqual({
      state: 'invalid', code: 'bid-value-differs', preview: null, asked: 0, still: { spent: false, valueSats: VALUE_SATS },
    });
  });

  it('P2PKH: a bid that states the coin\'s value shows the price and reaches the wallet', async () => {
    const { signedBid, pageWith } = await sellerAndBuyer(P2PKH);
    const { o, read } = await pageWith(signedBid());
    expect([read.state, read.preview?.pricePaidSats, read.catUtxoContent?.valueSats]).toEqual(['parsed', PRICE_SATS, VALUE_SATS]);
    let asked = 0;
    await expect(o.acceptBid(async () => { asked++; throw new Error('handed out'); })).rejects.toThrow('handed out');
    expect(asked).toBe(1);
  });

  it('P2WPKH: a bid that states the coin\'s value goes through, the cat at the buyer and the price at the seller', async () => {
    const { cat, paidTo, receive, signedBid, pageWith, sellerSigns } = await sellerAndBuyer(P2WPKH);
    const { o, read } = await pageWith(signedBid());
    expect([read.state, read.preview?.pricePaidSats, read.catUtxoContent?.valueSats]).toEqual(['parsed', PRICE_SATS, VALUE_SATS]);
    const { txid } = await o.acceptBid(sellerSigns);
    const tip = mineBlocks(1);
    await waitForElectrsSync(tip);
    await waitForOrdSync(tip);
    await waitForOrdStockSync(tip);
    const moved = await waitForCatAtAddress(cat.inscriptionId, receive);
    expect([moved.number, moved.satpoint, moved.value]).toEqual([cat.catNumber, `${txid}:0:0`, VALUE_SATS]);
    expect((await getUtxos(paidTo)).map((u) => [u.txid, u.vout, u.value])).toEqual([[txid, 1, VALUE_SATS + PRICE_SATS]]);
  });
});
