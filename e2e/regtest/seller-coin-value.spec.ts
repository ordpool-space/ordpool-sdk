/**
 * @test-kind chain
 * Real:   the accept-bid orchestrator, the coin read against stock ord and cat21-ord, the watch-only signer, bitcoind, electrs
 * Faked:  the buyer and the person at the wallet, who sign with throwaway keys
 * Proves: a bid is accepted at the value the ords name for the seller's coin, and one that states another value is
 *         refused before the wallet is asked, for a coin at a legacy and at a native segwit address
 */
import { beforeAll, describe, expect, it } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { buildCat21BidPsbt } from '../../src/cat21-bid/cat21-bid.helper';
import { Cat21AcceptBidOrchestrator, type AcceptBidSnapshot } from '../../src/cat21-bid/cat21-accept-bid-orchestrator';
import { parseCatId } from '../../src/cat21-core/cat-id';
import { inspectCatUtxoViaOrd } from '../../src/cat21-ord/inspect-cat-utxo';
import { esploraTxStatus } from '../../src/inscribe/inscribe-history';
import { Network, toScureNetwork } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { toPaymentAddress } from '../../src/wallet/address-types';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import {
  electrsUrl, ordStockUrl, ordUrl, fundCommonSats, getUtxos, mineBlocks, postTx, seedListedCat, waitForCatAtAddress, waitForElectrsSync,
  waitForOrdReady, waitForOrdStockReady, waitForOrdStockSync, waitForOrdSync, waitForUtxoAt,
} from './regtest-helpers';

const net = toScureNetwork(Network.Regtest);
const VALUE_SATS = 100_000;
const PRICE_SATS = 50_000;
const catUtxoContent = {
  inspectCatUtxo: (o: string) => inspectCatUtxoViaOrd(o, { ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), esploraApiUrl: electrsUrl(), contentScan: SCAN_WITHOUT_PALINDROMES }),
};

const newKey = () => {
  const priv = secp256k1.utils.randomPrivateKey();
  return { priv, pub: secp256k1.getPublicKey(priv, true) };
};
const COINS: Array<['P2PKH' | 'P2WPKH', (pub: Uint8Array) => { address?: string; script: Uint8Array }]> = [
  ['P2PKH', (pub) => btc.p2pkh(pub, net)],
  ['P2WPKH', (pub) => btc.p2wpkh(pub, net)],
];

/** A cat on a coin of VALUE_SATS, a funded buyer, and the seller's page for a bid that states `stated` for the coin. */
async function sellerAndBuyer(coinAt: (pub: Uint8Array) => { address?: string; script: Uint8Array }) {
  const seller = newKey();
  const buyer = newKey();
  const holder = coinAt(seller.pub);
  const paidTo = btc.p2wpkh(newKey().pub, net).address!;
  const cat = await seedListedCat({ ordinalsAddress: holder.address!, valueSats: VALUE_SATS });
  const funding = btc.p2wpkh(buyer.pub, net);
  await fundCommonSats(funding.address!, 0.004);
  const coin = await waitForUtxoAt(funding.address!, 400_000);
  const receive = btc.p2tr(schnorr.getPublicKey(buyer.priv), undefined, net).address!;

  const pageFor = async (stated: number) => {
    const bid = btc.Transaction.fromPSBT(buildCat21BidPsbt({
      walletType: KnownOrdinalWalletType.xpub, network: Network.Regtest,
      sellerInput: { txid: cat.txid, vout: cat.vout, value: stated, scriptPubKey: holder.script },
      buyerInputs: [{ txid: coin.txid, vout: coin.vout, value: coin.value, scriptPubKey: funding.script }],
      destinations: { buyerReceiveAddress: receive, sellerPaymentAddress: paidTo, buyerChangeAddress: funding.address! },
      priceSats: PRICE_SATS, feeSats: 1_500,
    }).psbt, { allowUnknownInputs: true });
    bid.signIdx(buyer.priv, 1, [btc.SigHash.ALL]);
    const o = new Cat21AcceptBidOrchestrator({
      catUtxoContent, network: Network.Regtest, txStatus: esploraTxStatus([electrsUrl()]),
      broadcast: async (h) => ({ txid: await postTx(h), channel: 'mempool' }),
    });
    const read = new Promise<AcceptBidSnapshot>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`the coin was not read; last state ${o.getSnapshot().state}, ${o.getSnapshot().errorMessage}`)), 60_000);
      o.subscribe((s) => { if (s.catUtxoContent !== null || s.state === 'invalid' || s.state === 'error') { clearTimeout(timer); resolve(s); } });
    });
    await o.setWallet({ type: KnownOrdinalWalletType.xpub, ordinalsAddress: holder.address!, ordinalsPublicKey: hex.encode(seller.pub.slice(1)), paymentAddress: paidTo });
    o.setExpectedNames({ catIds: [parseCatId(cat.txid)], inscriptionIds: [] });
    o.setExpectedCatUtxo({ txid: cat.txid, vout: cat.vout });
    o.setExpectedSellerPaymentAddress(toPaymentAddress(paidTo));
    o.setFloorPriceSats(PRICE_SATS);
    o.setPastedBid(base64.encode(bid.toPSBT()));
    return { o, read: await read };
  };
  return { seller, cat, paidTo, receive, pageFor };
}

describe('the value of the seller\'s coin', () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  it.each(COINS)('%s: a bid that states another value is refused, the wallet is not asked and the cat stays', async (_kind, coinAt) => {
    const { cat, pageFor } = await sellerAndBuyer(coinAt);
    const { o, read } = await pageFor(546);
    let asked = 0;
    await expect(o.acceptBid(async () => { asked++; throw new Error('handed out'); })).rejects.toThrow('No validated bid to accept');
    const still = await catUtxoContent.inspectCatUtxo(`${cat.txid}:${cat.vout}`);
    expect({ state: read.state, code: read.failureCode, preview: read.preview, asked, still: { spent: still.spent, valueSats: still.valueSats } }).toEqual({
      state: 'invalid', code: 'bid-value-differs', preview: null, asked: 0, still: { spent: false, valueSats: VALUE_SATS },
    });
  });

  it('P2PKH: a bid that states the coin\'s value shows the price and reaches the wallet', async () => {
    const { pageFor } = await sellerAndBuyer(COINS[0][1]);
    const { o, read } = await pageFor(VALUE_SATS);
    expect([read.state, read.preview?.pricePaidSats, read.catUtxoContent?.valueSats]).toEqual(['parsed', PRICE_SATS, VALUE_SATS]);
    let asked = 0;
    await expect(o.acceptBid(async () => { asked++; throw new Error('handed out'); })).rejects.toThrow('handed out');
    expect(asked).toBe(1);
  });

  it('P2WPKH: a bid that states the coin\'s value goes through, the cat at the buyer and the price at the seller', async () => {
    const { seller, cat, paidTo, receive, pageFor } = await sellerAndBuyer(COINS[1][1]);
    const { o, read } = await pageFor(VALUE_SATS);
    expect([read.state, read.preview?.pricePaidSats, read.catUtxoContent?.valueSats]).toEqual(['parsed', PRICE_SATS, VALUE_SATS]);
    const { txid } = await o.acceptBid(async (unsigned) => {
      const tx = btc.Transaction.fromPSBT(base64.decode(unsigned.base64), { allowUnknownInputs: true });
      tx.signIdx(seller.priv, 0, [btc.SigHash.ALL]);
      tx.finalize();
      return base64.encode(tx.toPSBT());
    });
    const tip = mineBlocks(1);
    await waitForElectrsSync(tip);
    await waitForOrdSync(tip);
    await waitForOrdStockSync(tip);
    const moved = await waitForCatAtAddress(cat.inscriptionId, receive);
    expect([moved.number, moved.satpoint, moved.value]).toEqual([cat.catNumber, `${txid}:0:0`, VALUE_SATS]);
    expect((await getUtxos(paidTo)).map((u) => [u.txid, u.vout, u.value])).toEqual([[txid, 1, VALUE_SATS + PRICE_SATS]]);
  });
});
