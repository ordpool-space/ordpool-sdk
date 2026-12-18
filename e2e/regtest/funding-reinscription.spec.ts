/**
 * The funding coin's first sat on the regtest stack: an inscribe without a
 * sat source puts its inscription there, a mint its cat. When that sat
 * already carries an inscription or a cat, the SDK reads it with the real
 * scanner (stock ord and cat21-ord), states it word for word, refuses until
 * the token of exactly that request is given, and once confirmed the
 * transaction lands and the output holds both, the old one and the new one.
 */

import { beforeAll, describe, expect, it } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { base64 } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { randomBytes } from 'node:crypto';

import { executeInscribe, simulateInscribe, type InscribeCoreParams } from '../../src/cat21-core/inscribe.core';
import { executeMint, simulateMint, type MintCoreParams } from '../../src/cat21-core/mint.core';
import type { BroadcastPort, SignPort, UtxosPort } from '../../src/cat21-core/ports';
import { parseCatId } from '../../src/cat21-core/cat-id';
import { cat21OrdKeyOfCat } from '../../src/cat21-ord/cat21-ord-cat-key';
import { UtxoContentScanner } from '../../src/cat21-mint/utxo-content-scanner.service';
import { consentRequestsOf } from '../../src/inscribe/inscribe-asset-consent';
import { InscribeInputError } from '../../src/inscribe/inscribe-errors';
import { esploraInscribeTransport } from '../../src/inscribe/inscribe-package-broadcast';
import { Network, toScureNetwork } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import {
  ELECTRS_URL,
  ORD_STOCK_URL,
  ORD_URL,
  getCat21OrdOutputCats,
  getStockOrdOutputInscriptions,
  getUtxos,
  mineBlocks,
  postTx,
  seedInscribedCoin,
  seedListedCat,
  waitForElectrsSync,
  waitForOrdReady,
  waitForOrdStockReady,
  waitForOrdStockSync,
  waitForOrdSync,
} from './regtest-helpers';

const net = Network.Regtest;
const scure = toScureNetwork(net);
const scanner = new UtxoContentScanner({
  mempoolApiUrl: ELECTRS_URL, cat21ApiUrl: '', ordApiUrl: ORD_STOCK_URL, cat21OrdApiUrl: ORD_URL, contentScan: SCAN_WITHOUT_PALINDROMES,
});

/** A fresh payer per case, so no other spec's coins sit at its address. */
function payer() {
  const priv = sha256(randomBytes(32));
  const pub = secp256k1.getPublicKey(priv, true);
  const address = btc.p2wpkh(pub, scure).address;
  const recipient = btc.p2tr(secp256k1.getPublicKey(sha256(randomBytes(32)), true).subarray(1, 33), undefined, scure, true).address;
  if (address === undefined || recipient === undefined) throw new Error('no address for the generated key');
  const utxos: UtxosPort = {
    spendableUtxos: async (addr) => (await getUtxos(addr)).map((u) => ({ txid: u.txid, vout: u.vout, value: u.value })),
  };
  return { priv, pub, address, recipient, utxos };
}

const refusalOf = async (p: Promise<unknown>): Promise<InscribeInputError> => {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(InscribeInputError);
  return err as InscribeInputError;
};

async function settle(): Promise<void> {
  const tip = mineBlocks(1);
  await waitForElectrsSync(tip);
  await waitForOrdSync(tip);
  await waitForOrdStockSync(tip);
}

describe('the funding coin\'s first sat already carries something', () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  it('inscribe: refused until the reinscription is confirmed, then the reveal output holds both inscriptions', async () => {
    const p = payer();
    // The inscription sits on the seeded coin's first sat, and it is the only coin.
    const seeded = await seedInscribedCoin({ address: p.address, valueSats: 30_000 });
    await settle();

    const params = (over: Partial<InscribeCoreParams> = {}): InscribeCoreParams => ({
      walletType: KnownOrdinalWalletType.xpub,
      paymentPublicKey: p.pub,
      paymentAddress: p.address,
      recipientAddress: p.recipient,
      body: new TextEncoder().encode('a second inscription on the funding coin\'s first sat'),
      contentType: 'text/plain;charset=utf-8',
      feeRatePerVbyte: 2,
      network: net,
      fundingTopology: 'separate-payment-address',
      ...over,
    });
    const ports = { utxos: p.utxos, scan: scanner, catUtxoContent: scanner };

    const err = await refusalOf(simulateInscribe(params(), ports));
    const [request] = consentRequestsOf(err);
    expect({ code: err.code, statements: request.statements }).toEqual({
      code: 'funding-reinscription-unconfirmed',
      statements: [`I know that this is a reinscription: the new inscription goes onto a sat that already carries Inscription ${seeded.inscriptionId}, and both go to the recipient.`],
    });

    const result = await executeInscribe(params({ assetConsents: [{ token: request.token }] }), {
      ...ports,
      transport: esploraInscribeTransport([ELECTRS_URL]),
      promptForSignedPsbt: async (unsigned) => {
        const psbt = btc.Transaction.fromPSBT(base64.decode(unsigned.base64));
        psbt.signIdx(p.priv, 0);
        psbt.finalize();
        return base64.encode(psbt.toPSBT(0));
      },
    }, { assetSpend: 'after-notice' });
    await settle();

    const held = await getStockOrdOutputInscriptions(`${result.revealTxId}:0`);
    expect([...held].sort()).toEqual([seeded.inscriptionId, `${result.revealTxId}i0`].sort());
  }, 600_000);

  it('mint: refused until "… already carries Cat #n" is confirmed, then output 0 holds both cats', async () => {
    const p = payer();
    // The cat is minted onto the seeded coin's first sat, and it is the only coin.
    const seeded = await seedListedCat({ ordinalsAddress: p.address, valueSats: 50_000 });
    await settle();

    const params = (over: Partial<MintCoreParams> = {}): MintCoreParams => ({
      walletType: KnownOrdinalWalletType.cat21wallet,
      network: net,
      paymentPublicKey: p.pub,
      paymentAddress: p.address,
      recipientAddress: p.recipient,
      feeRatePerVbyte: 2,
      fundingTopology: 'separate-payment-address',
      ...over,
    });
    const sign: SignPort = {
      sign: async (psbt, indexes) => {
        const tx = btc.Transaction.fromPSBT(psbt);
        const idxs = indexes === 'all' ? Array.from({ length: tx.inputsLength }, (_, i) => i) : indexes;
        for (const i of idxs) tx.signIdx(p.priv, i, [btc.SigHash.DEFAULT, btc.SigHash.ALL]);
        tx.finalize();
        return { hex: tx.hex, weight: tx.weight };
      },
    };
    const broadcast: BroadcastPort = { broadcast: async (hex) => ({ txid: await postTx(hex), channel: 'mempool' }) };
    const ports = { utxos: p.utxos, scan: scanner, catUtxoContent: scanner };

    const err = await refusalOf(simulateMint(params(), ports));
    const [request] = consentRequestsOf(err);
    expect({ code: err.code, statements: request.statements }).toEqual({
      code: 'funding-reinscription-unconfirmed',
      statements: [`I know that the new cat goes onto a sat that already carries Cat #${seeded.catNumber}, and both go to the recipient.`],
    });

    const out = await executeMint(params({ assetConsents: [{ token: request.token }] }), { ...ports, sign, broadcast }, { assetSpend: 'after-notice' });
    await settle();

    const cats = await getCat21OrdOutputCats(`${out.txid}:0`);
    expect([...cats].sort()).toEqual([seeded.inscriptionId, cat21OrdKeyOfCat(parseCatId(out.txid))].sort());
  }, 600_000);
});
