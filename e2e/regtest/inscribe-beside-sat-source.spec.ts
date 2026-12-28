/**
 * An inscription onto the sat of another coin, on the regtest stack: the coin
 * that pays is read with the real scanner (stock ord and cat21-ord) and
 * followed through the built commit and reveal. What the request says about
 * the inscription on it is what stock ord shows afterwards.
 */

import { beforeAll, describe, expect, it } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64 } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { randomBytes } from 'node:crypto';

import type { AssetConsentRequest } from '../../src/cat21-core/asset-consent';
import { executeInscribe, simulateInscribe, type InscribeCoreParams } from '../../src/cat21-core/inscribe.core';
import { UtxoContentScanner } from '../../src/cat21-mint/utxo-content-scanner.service';
import { consentRequestsOf } from '../../src/inscribe/inscribe-asset-consent';
import { InscribeInputError } from '../../src/inscribe/inscribe-errors';
import { esploraInscribeTransport } from '../../src/inscribe/inscribe-package-broadcast';
import { Network, toScureNetwork } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { memoryWalletHistory } from '../../src/testing/inscribe-transport';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import {
  esploraUrl, getStockOrdInscription, getTx, getUtxos, mempoolApiUrl, mineBlocks, ordStockUrl, ordUrl, rpc, seedInscribedCoin,
  waitForEsploraSync, waitForOrdReady, waitForOrdStockReady, waitForOrdStockSync, waitForOrdSync,
} from './regtest-helpers';

const net = Network.Regtest;
const scure = toScureNetwork(net);
const scanner = new UtxoContentScanner({
  mempoolApiUrl: mempoolApiUrl(), cat21ApiUrl: '', ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), contentScan: SCAN_WITHOUT_PALINDROMES,
});
const COIN_SATS = 30_000;
/**
 * The commit spends the chosen coin first and the paying coin after it. At the
 * fee rate used here a chosen coin of 546 sats ends inside the commit output,
 * which the paying coin fills up; one of 2,000 sats covers that output alone,
 * and every sat of the paying coin is change.
 */
const FILLED_UP_BY_THE_PAYING_COIN = 546;
const COVERS_THE_COMMIT_OUTPUT = 2_000;

async function settle(): Promise<void> {
  const tip = mineBlocks(1);
  await waitForEsploraSync(tip);
  await waitForOrdSync(tip);
  await waitForOrdStockSync(tip);
}

/** A wallet of its own with two coins: a plain one whose sat is chosen, and one with an inscription that has to pay. */
async function walletWith(inscriptionAt: number | undefined, chosenSats: number) {
  const priv = new Uint8Array(randomBytes(32));
  const pub = secp256k1.getPublicKey(priv, true);
  const payment = btc.p2wpkh(pub, scure).address;
  const ordinals = btc.p2tr(schnorr.getPublicKey(priv), undefined, scure, true);
  if (payment === undefined || ordinals.address === undefined) throw new Error('no address for the generated key');
  const paying = await seedInscribedCoin({ address: payment, valueSats: COIN_SATS, ...(inscriptionAt === undefined ? {} : { inscriptionAt }) });
  rpc('-rpcwallet=ordpool-e2e', '-named', 'sendtoaddress', `address=${ordinals.address}`, `amount=${(chosenSats / 1e8).toFixed(8)}`, 'fee_rate=2');
  await settle();
  const [chosen] = await getUtxos(ordinals.address);
  if (chosen.value !== chosenSats) throw new Error(`the chosen coin holds ${chosen.value} sats, not ${chosenSats}`);
  const params: InscribeCoreParams = {
    walletType: KnownOrdinalWalletType.xpub, network: net, paymentPublicKey: pub, paymentAddress: payment,
    recipientAddress: ordinals.address, ownAddresses: [ordinals.address], fundingTopology: 'separate-payment-address',
    body: new TextEncoder().encode('onto a sat of another coin'), contentType: 'text/plain;charset=utf-8', feeRatePerVbyte: 2,
    satSource: { txid: chosen.txid, vout: chosen.vout, value: chosen.value, scriptPubKey: ordinals.script, tapInternalKey: schnorr.getPublicKey(priv), address: ordinals.address, offset: 0 },
  };
  const ports = {
    utxos: { spendableUtxos: async (address: string) => (await getUtxos(address)).map((u) => ({ txid: u.txid, vout: u.vout, value: u.value })) },
    scan: scanner, catUtxoContent: scanner,
  };
  /** What is asked before anything is signed; a rare sat a seeded coin opens on is asked about too. */
  const requests = async (): Promise<ReadonlyArray<AssetConsentRequest>> => {
    try {
      return (await simulateInscribe(params, ports)).assetConsentRequests;
    } catch (err) {
      if (err instanceof InscribeInputError) return consentRequestsOf(err);
      throw err;
    }
  };
  const inscribe = async (asked: ReadonlyArray<AssetConsentRequest>) => {
    const result = await executeInscribe({ ...params, ordinalsAddress: params.recipientAddress, assetConsents: asked.map((r) => ({ token: r.token })) }, {
      ...ports,
      transport: esploraInscribeTransport([esploraUrl()], { history: memoryWalletHistory() }),
      promptForSignedPsbt: async (unsigned) => {
        const psbt = btc.Transaction.fromPSBT(base64.decode(unsigned.base64));
        for (let i = 0; i < psbt.inputsLength; i++) psbt.signIdx(priv, i, [btc.SigHash.DEFAULT, btc.SigHash.ALL]);
        psbt.finalize();
        return base64.encode(psbt.toPSBT(0));
      },
    }, { assetSpend: 'after-notice' });
    await settle();
    return result;
  };
  return { payment, paying, requests, inscribe };
}

/** Where the requests say the inscription goes; empty when none names it. */
const saidOf = (asked: ReadonlyArray<AssetConsentRequest>, id: string) =>
  asked.flatMap((r) => r.items).filter((i) => i.kind === 'inscription' && i.id === id).map((i) => i.destination.kind);
const transactionHolding = async (id: string): Promise<string> => {
  const { satpoint } = await getStockOrdInscription(id) as { satpoint: string };
  return satpoint.split(':')[0];
};

describe('an inscription onto a sat of another coin: the coin that pays', () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  it('its inscription on the first sat is asked about, and ord finds it where the request says', async () => {
    const w = await walletWith(undefined, FILLED_UP_BY_THE_PAYING_COIN);
    const asked = await w.requests();
    expect(saidOf(asked, w.paying.inscriptionId)).toEqual(['fee']);
    const { revealTxId } = await w.inscribe(asked);
    const block = JSON.parse(rpc('getblock', rpc('getbestblockhash').trim())) as { tx: string[] };
    expect({ made: await transactionHolding(`${revealTxId}i0`), old: await transactionHolding(w.paying.inscriptionId) }).toEqual({ made: revealTxId, old: block.tx[0] });
  }, 900_000);

  it.each([
    ['in the middle of the coin', COIN_SATS / 2, FILLED_UP_BY_THE_PAYING_COIN],
    ['on the first sat, with a chosen coin that covers the commit output alone', undefined, COVERS_THE_COMMIT_OUTPUT],
  ])('its inscription %s is not asked about, and ord finds it back at the payment address', async (_where, inscriptionAt, chosenSats) => {
    const w = await walletWith(inscriptionAt, chosenSats);
    const asked = await w.requests();
    expect(saidOf(asked, w.paying.inscriptionId)).toEqual([]);
    const { commitTxId, revealTxId } = await w.inscribe(asked);
    const { satpoint } = await getStockOrdInscription(w.paying.inscriptionId) as { satpoint: string };
    const [txid, vout] = satpoint.split(':');
    expect({ made: await transactionHolding(`${revealTxId}i0`), in: txid, at: (await getTx(txid)).vout[Number(vout)].scriptpubkey_address })
      .toEqual({ made: revealTxId, in: commitTxId, at: w.payment });
  }, 900_000);
});
