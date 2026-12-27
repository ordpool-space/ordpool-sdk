/**
 * @test-kind chain
 * Real:   simulateTransfer, executeTransfer, the seller's page (Cat21AcceptBidOrchestrator), the cat coin read, bitcoind, esplora, both ords
 * Faked:  the person at the wallet, who signs with throwaway keys
 * Proves: a rare sat on a cat's coin is named, with a checkbox, when it goes to the recipient of a transfer or the buyer
 *         of a bid, also when it is the cat's own sat, and arrives there once confirmed; a rare sat that comes back to
 *         the wallet is told in one line without a checkbox; a coin with nothing but the cat says and asks nothing
 */
import { beforeAll, describe, expect, it } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import * as btc from '@scure/btc-signer';

import { CatUtxoRefusedError } from '../../src/cat21-core/cat-utxo-content';
import type { AssetConsent, AssetConsentRequest } from '../../src/cat21-core/asset-consent';
import { executeTransfer, simulateTransfer, type TransferCoreParams } from '../../src/cat21-core/transfer.core';
import { UtxoContentScanner } from '../../src/cat21-mint/utxo-content-scanner.service';
import { keepNumbersOnOneLine as nb } from '../../src/format/mempool-format';
import { Network, toScureNetwork } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import {
  fundCommonSats, getStockOrdSatPlace, getUtxos, mempoolApiUrl, mineIndexed, ordStockUrl, ordUrl, postTx, seedCatCoin, waitForOrdReady, waitForOrdStockReady,
  type CatCoinExtras, type SeededCatCoin,
} from './regtest-helpers';
import { P2WPKH, sellerAndBuyer } from './seller-and-buyer';

const net = toScureNetwork(Network.Regtest);

beforeAll(async () => {
  await waitForOrdReady();
  await waitForOrdStockReady();
});

/** A cat coin of a throwaway wallet with `extras`, and a transfer of it to someone else. */
async function transferOf(valueSats: number, extras: CatCoinExtras) {
  const paymentKey = secp256k1.utils.randomPrivateKey();
  const ordinalsKey = secp256k1.utils.randomPrivateKey();
  const paymentPublicKey = secp256k1.getPublicKey(paymentKey, true);
  const ordinalsPublicKey = schnorr.getPublicKey(ordinalsKey);
  const paymentAddress = btc.p2wpkh(paymentPublicKey, net).address!;
  const ordinalsAddress = btc.p2tr(ordinalsPublicKey, undefined, net).address!;
  const recipientAddress = btc.p2tr(schnorr.getPublicKey(secp256k1.utils.randomPrivateKey()), undefined, net).address!;
  const cat = await seedCatCoin({ ordinalsAddress, valueSats, extras });
  await fundCommonSats(paymentAddress, 0.001);
  const scanner = new UtxoContentScanner({
    mempoolApiUrl: mempoolApiUrl(), cat21ApiUrl: '', ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), contentScan: SCAN_WITHOUT_PALINDROMES,
  });
  const ports = { utxos: { spendableUtxos: (address: string) => getUtxos(address) }, scan: scanner, catUtxoContent: scanner };
  const params = (over: Partial<TransferCoreParams>): TransferCoreParams => ({
    walletType: KnownOrdinalWalletType.xpub, network: Network.Regtest, ordinalsPublicKey, ordinalsAddress, paymentPublicKey, paymentAddress,
    catUtxo: { txid: cat.txid, vout: cat.vout, value: cat.value }, expectedCatId: cat.txid, recipientAddress, feeRatePerVbyte: 2, ...over,
  });
  /** What the preview asks to confirm; null when it asks nothing. */
  const asks = async (over: Partial<TransferCoreParams> = {}): Promise<AssetConsentRequest | null> => {
    try {
      const { status, assetConsentRequest } = await simulateTransfer(params(over), ports);
      if (status !== 'ready') throw new Error(`the transfer is ${status}`);
      return assetConsentRequest;
    } catch (err) {
      if (err instanceof CatUtxoRefusedError) return err.consentRequest;
      throw err;
    }
  };
  /** What the preview tells without asking. */
  const tells = async (over: Partial<TransferCoreParams> = {}) => (await simulateTransfer(params(over), ports)).landingInfo;
  const send = async (assetConsents: AssetConsent[], over: Partial<TransferCoreParams> = {}) => {
    const { txid } = await executeTransfer(params({ ...over, assetConsents }), {
      ...ports,
      sign: {
        sign: async (psbt) => {
          const tx = btc.Transaction.fromPSBT(psbt);
          tx.signIdx(ordinalsKey, 0, [btc.SigHash.DEFAULT, btc.SigHash.ALL]);
          for (let i = 1; i < tx.inputsLength; i++) tx.signIdx(paymentKey, i, [btc.SigHash.ALL]);
          tx.finalize();
          return { hex: tx.hex, weight: tx.weight };
        },
      },
      broadcast: { broadcast: async (hex) => ({ txid: await postTx(hex), channel: 'mempool' }) },
    }, { assetSpend: 'after-notice' });
    await mineIndexed();
    return txid;
  };
  return { cat, recipientAddress, asks, tells, send };
}

/** The assets a request names and where each goes. */
const named = (request: AssetConsentRequest | null) =>
  request && request.items.map((i) => ({ kind: i.kind, id: i.id, to: i.destination.kind, address: i.destination.address }));

/** The line for a rare sat that stays with the wallet. */
const staysYours = async ({ rareSat }: { rareSat: SeededCatCoin['rareSat'] }) => {
  const { rarity, block } = await getStockOrdSatPlace(rareSat!.sat);
  return [nb(`The ${rarity} sat from block ${block} is not lost: it stays yours.`)];
};

describe('a transfer of a cat whose coin also carries a rare sat', () => {
  it.each([
    ['elsewhere on a coin of 9,000 sats', 9_000, 5_000],
    ["the cat's own sat, on a coin of 546 sats", 546, 0],
  ])('%s: named with the recipient, and it arrives there once confirmed', async (_name, valueSats, rareSatAt) => {
    const t = await transferOf(valueSats, { rareSatAt });
    const request = await t.asks();
    expect(named(request)).toEqual([{ kind: 'rare-sat', id: String(t.cat.rareSat!.sat), to: 'recipient', address: t.recipientAddress }]);
    const txid = await t.send([{ token: request!.token }]);
    expect((await getStockOrdSatPlace(t.cat.rareSat!.sat)).satpoint).toBe(`${txid}:0:${rareSatAt}`);
  });

  it('comes back as change of a smaller cat coin: one line says so, no checkbox', async () => {
    const t = await transferOf(9_000, { rareSatAt: 5_000 });
    expect(named(await t.asks({ targetPostageSats: 546 }))).toBeNull();
    expect(await t.tells({ targetPostageSats: 546 })).toEqual(await staysYours(t.cat));
    const txid = await t.send([], { targetPostageSats: 546 });
    expect((await getStockOrdSatPlace(t.cat.rareSat!.sat)).satpoint).toBe(`${txid}:1:${5_000 - 546}`);
  });

  it('no rare sat on the coin: no checkbox', async () => {
    const t = await transferOf(9_000, {});
    expect(named(await t.asks())).toBeNull();
    expect(await t.tells()).toEqual([]);
  });
});

describe("a bid on a cat whose coin also carries a rare sat, on the seller's page", () => {
  it('named with the buyer, and it arrives there once confirmed', async () => {
    const { cat, receive, signedBid, pageWith, sellerSigns } = await sellerAndBuyer(P2WPKH, { rareSatAt: 60_000 });
    const { o, read } = await pageWith(signedBid());
    expect({ named: named(read.assetConsentRequest), given: read.assetConsentGiven }).toEqual({
      named: [{ kind: 'rare-sat', id: String(cat.rareSat!.sat), to: 'buyer', address: receive }], given: false,
    });
    o.setAssetConsents([{ token: read.assetConsentRequest!.token }]);
    const { txid } = await o.acceptBid(sellerSigns);
    await mineIndexed();
    expect((await getStockOrdSatPlace(cat.rareSat!.sat)).satpoint).toBe(`${txid}:0:60000`);
  });

  it("comes back to the seller with the price when the buyer's output is smaller than the coin: one line says so, no checkbox", async () => {
    const { cat, signedBid, pageWith, sellerSigns } = await sellerAndBuyer(P2WPKH, { rareSatAt: 60_000 });
    const { o, read } = await pageWith(signedBid({ catOutputSats: 10_000 }));
    expect({ named: named(read.assetConsentRequest), given: read.assetConsentGiven, told: read.landingInfo }).toEqual({ named: null, given: true, told: await staysYours(cat) });
    const { txid } = await o.acceptBid(sellerSigns);
    await mineIndexed();
    expect((await getStockOrdSatPlace(cat.rareSat!.sat)).satpoint).toBe(`${txid}:1:50000`);
  });

  it('no rare sat on the coin: no checkbox', async () => {
    const { signedBid, pageWith } = await sellerAndBuyer(P2WPKH);
    const { read } = await pageWith(signedBid());
    expect({ named: named(read.assetConsentRequest), given: read.assetConsentGiven, told: read.landingInfo }).toEqual({ named: null, given: true, told: [] });
  });
});
