/**
 * @test-kind unit
 * Real:   estimateTransferBeforeConnect, estimateMakeBidBeforeConnect, and
 *         the connected flows they must agree with (simulateTransfer,
 *         simulateCreateBid)
 * Faked:  the connected flows' UTXO and scan ports: one clean coin, the
 *         pre-connect wallet's own
 * Proves: before a wallet is connected, a transfer and a bid are quoted
 *         at the fee the connected flow computes for the same wallet, and an
 *         bid's total adds the price and the seller's coin to it
 */
import { describe, expect, it } from '@jest/globals';
import * as btc from '@scure/btc-signer';

import { getDummyKeypair } from '../cat21-fee/dummy-keypair.js';
import { preConnectWallet } from '../cat21-fee/pre-connect-funding.js';
import { Network, toScureNetwork } from '../network.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { estimateMakeBidBeforeConnect, estimateTransferBeforeConnect } from './cat-pre-connect-estimates.js';
import { simulateCreateBid } from './create-bid.core.js';
import { ContentScanPort, UtxosPort } from './ports.js';
import { simulateTransfer } from './transfer.core.js';
import { ONE_CAT_ID, oneCatUtxoPort } from './cat-utxo-content.fixtures.js';
import type { CatUtxoContentPort } from './cat-utxo-content.js';

const wallet = preConnectWallet(Network.Mainnet);
const dummy = getDummyKeypair(toScureNetwork(Network.Mainnet));

function holdingThePreConnectCoin(): { catUtxoContent: CatUtxoContentPort; utxos: UtxosPort; scan: ContentScanPort } {
  const { txid, vout, value } = wallet.fundingUtxo;
  return { catUtxoContent: oneCatUtxoPort, utxos: { spendableUtxos: async () => [{ txid, vout, value }] }, scan: { classify: async () => 'clean' } };
}

describe('estimateTransferBeforeConnect', () => {
  it.each([10, 0.1, 2.7])('at %p sat/vB: the fee the connected transfer quotes for the same wallet and cat', async (rate) => {
    const connected = await simulateTransfer({
      walletType: KnownOrdinalWalletType.unisat,
      network: Network.Mainnet,
      ordinalsPublicKey: dummy.xOnlyDummyPublicKey,
      ordinalsAddress: dummy.addressP2TR,
      paymentPublicKey: wallet.paymentPublicKey,
      paymentAddress: wallet.paymentAddress,
      catUtxo: { txid: '9'.repeat(64), vout: 1, value: 546 },
      expectedCatId: ONE_CAT_ID,
      recipientAddress: wallet.recipientAddress,
      feeRatePerVbyte: rate,
    }, holdingThePreConnectCoin());
    if (connected.feeSats === null) throw new Error(`the connected transfer did not build: ${connected.status}`);

    expect(estimateTransferBeforeConnect({ feeRatePerVbyte: rate, network: Network.Mainnet })).toEqual({
      isEstimate: true, totalSats: connected.feeSats, networkFeeSats: connected.feeSats, vsize: connected.vsize,
    });
  });

  it('at 10 sat/vB a transfer costs 2100 sats for 210 vB', () => {
    expect(estimateTransferBeforeConnect({ feeRatePerVbyte: 10, network: Network.Mainnet })).toEqual({
      isEstimate: true, totalSats: 2100, networkFeeSats: 2100, vsize: 210,
    });
  });

  it('a rate that is not positive is refused, never quoted', () => {
    expect(() => estimateTransferBeforeConnect({ feeRatePerVbyte: 0, network: Network.Mainnet }))
      .toThrow('feeRatePerVbyte must be positive');
  });
});

describe('estimateMakeBidBeforeConnect', () => {
  it.each([
    [10, 21_000, 546],
    [0.1, 21_000, 546],
    [2.7, 100_000, 9_000],
  ])('at %p sat/vB, price %p, cat on %p sats: the connected bid\'s fee, plus price and cat', async (rate, priceSats, catValueSats) => {
    const connected = await simulateCreateBid({
      walletType: KnownOrdinalWalletType.unisat,
      network: Network.Mainnet,
      paymentPublicKey: wallet.paymentPublicKey,
      paymentAddress: wallet.paymentAddress,
      buyerReceiveAddress: wallet.recipientAddress,
      sellerPaymentAddress: wallet.paymentAddress,
      targetCat: {
        txid: '9'.repeat(64), vout: 1, value: catValueSats,
        scriptPubKey: btc.p2tr(dummy.xOnlyDummyPublicKey, undefined, btc.NETWORK).script,
      },
      expectedCatIds: [ONE_CAT_ID],
      expectedInscriptionIds: [],
      priceSats,
      feeRatePerVbyte: rate,
    }, holdingThePreConnectCoin());
    if (connected.feeSats === null || connected.changeSats === null) {
      throw new Error(`the connected bid did not build: ${connected.status}`);
    }

    expect(estimateMakeBidBeforeConnect({ feeRatePerVbyte: rate, network: Network.Mainnet, priceSats, catValueSats })).toEqual({
      isEstimate: true,
      totalSats: wallet.fundingUtxo.value - connected.changeSats,
      networkFeeSats: connected.feeSats,
      vsize: connected.vsize,
      priceSats,
      catValueSats,
    });
  });

  it('price 21 000 for a cat on 546 sats at 10 sat/vB: 21 000 + 546 + the fee', () => {
    const estimate = estimateMakeBidBeforeConnect({ feeRatePerVbyte: 10, network: Network.Mainnet, priceSats: 21_000, catValueSats: 546 });
    expect([estimate.totalSats - estimate.networkFeeSats, estimate.networkFeeSats, estimate.vsize]).toEqual([21_546, 2410, 241]);
  });

  it.each([[0, 'priceSats must be positive; got 0'], [-5, 'priceSats must be positive; got -5']])(
    'a price of %p is refused', (priceSats, message) => {
      expect(() => estimateMakeBidBeforeConnect({ feeRatePerVbyte: 10, network: Network.Mainnet, priceSats, catValueSats: 546 }))
        .toThrow(message);
    },
  );
});

describe('cat pre-connect estimates through the main entry', () => {
  it('exports both', async () => {
    const main: Record<string, unknown> = await import('../index.js');
    expect([main['estimateTransferBeforeConnect'], main['estimateMakeBidBeforeConnect']])
      .toEqual([estimateTransferBeforeConnect, estimateMakeBidBeforeConnect]);
  });
});
