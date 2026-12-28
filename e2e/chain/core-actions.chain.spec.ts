/**
 * @test-kind chain
 * Real:   executeMint, executeTransfer and executeInscribe over the shipping coin scanner, bitcoind 30, the chosen Esplora
 *         server (rbitcoin or ordpool-electrs) for coins and broadcast, stock ord, cat21-ord
 * Faked:  the person at the wallet, who signs with a throwaway key
 * Proves: on whichever server the stack asks, a cat is minted, a cat on a coin of 9,000 sats moves with every sat it sits
 *         on, and an inscription lands at its recipient, each read back from the ords; what the server accepted is in the
 *         next block
 */
import { beforeAll, describe, expect, it } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { base64 } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { randomBytes } from 'node:crypto';

import { executeInscribe } from '../../src/cat21-core/inscribe.core';
import { executeMint } from '../../src/cat21-core/mint.core';
import { executeTransfer } from '../../src/cat21-core/transfer.core';
import { UtxoContentScanner } from '../../src/cat21-mint/utxo-content-scanner.service';
import { esploraInscribeTransport } from '../../src/inscribe/inscribe-package-broadcast';
import { Network, toScureNetwork } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { memoryWalletHistory } from '../../src/testing/inscribe-transport';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import {
  esploraUrl, fundCommonSats, getStockOrdInscription, getUtxos, mempoolApiUrl, mineBlocks, ordStockUrl, ordUrl, postTx, rpc, seedListedCat,
  waitForCatAtAddress, waitForEsploraSync, waitForOrdReady, waitForOrdStockReady, waitForOrdStockSync, waitForOrdSync,
} from '../regtest/regtest-helpers';
import { esploraMempoolTxids } from '../regtest/node-mempool';
import { esploraServer } from '../stack-ports';

const network = Network.Regtest;
const scure = toScureNetwork(network);
const CAT_SATS = 9_000;
const scanner = new UtxoContentScanner({
  mempoolApiUrl: mempoolApiUrl(), cat21ApiUrl: '', ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), contentScan: SCAN_WITHOUT_PALINDROMES,
});

async function settle(): Promise<void> {
  const tip = mineBlocks(1);
  await waitForEsploraSync(tip);
  await waitForOrdSync(tip);
  await waitForOrdStockSync(tip);
}

/** A wallet of its own with one plain coin, and a recipient that is somebody else. */
async function person() {
  const key = new Uint8Array(randomBytes(32));
  const pub = secp256k1.getPublicKey(key, true);
  const paymentAddress = btc.p2wpkh(pub, scure).address!;
  const ordinalsAddress = btc.p2tr(pub.subarray(1, 33), undefined, scure, true).address!;
  const recipientAddress = btc.p2tr(secp256k1.getPublicKey(new Uint8Array(randomBytes(32)), true).subarray(1, 33), undefined, scure, true).address!;
  await fundCommonSats(paymentAddress, 0.01);
  await settle();
  const signed = (psbt: Uint8Array): btc.Transaction => {
    const tx = btc.Transaction.fromPSBT(psbt);
    for (let i = 0; i < tx.inputsLength; i++) tx.signIdx(key, i, [btc.SigHash.DEFAULT, btc.SigHash.ALL]);
    tx.finalize();
    return tx;
  };
  return {
    of: { walletType: KnownOrdinalWalletType.cat21wallet, network, paymentPublicKey: pub, paymentAddress, recipientAddress, feeRatePerVbyte: 2 },
    ordinals: { ordinalsAddress, ordinalsPublicKey: pub.subarray(1, 33) },
    signed,
    reads: {
      utxos: { spendableUtxos: async (address: string) => (await getUtxos(address)).map((u) => ({ txid: u.txid, vout: u.vout, value: u.value })) },
      scan: scanner, catUtxoContent: scanner,
    },
    sends: {
      sign: { sign: async (psbt: Uint8Array) => { const tx = signed(psbt); return { hex: tx.hex, weight: tx.weight }; } },
      broadcast: { broadcast: async (hex: string) => ({ txid: await postTx(hex), channel: 'mempool' as const }) },
    },
  };
}

describe(`the core actions against ${esploraServer()}`, () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  it('mint: the new cat sits at the recipient', async () => {
    const p = await person();
    const { txid } = await executeMint(p.of, { ...p.reads, ...p.sends }, { assetSpend: 'refuse' });
    await settle();
    const cat = await waitForCatAtAddress(`${txid}i0`, p.of.recipientAddress);
    expect([cat.satpoint, cat.value]).toEqual([`${txid}:0:0`, 546]);
  });

  it(`transfer: a cat on ${CAT_SATS} sats arrives with all of them`, async () => {
    const p = await person();
    const cat = await seedListedCat({ ordinalsAddress: p.ordinals.ordinalsAddress, valueSats: CAT_SATS });
    await settle();
    const { txid } = await executeTransfer(
      { ...p.of, ...p.ordinals, catUtxo: { txid: cat.txid, vout: cat.vout, value: CAT_SATS }, expectedCatId: cat.txid },
      { ...p.reads, ...p.sends }, { assetSpend: 'refuse' },
    );
    await settle();
    const moved = await waitForCatAtAddress(cat.inscriptionId, p.of.recipientAddress);
    expect([moved.satpoint, moved.value]).toEqual([`${txid}:0:0`, CAT_SATS]);
  });

  it('inscribe: commit and reveal go out together and stock ord finds the inscription', async () => {
    const p = await person();
    const { revealTxId } = await executeInscribe(
      { ...p.of, ordinalsAddress: p.of.recipientAddress, walletType: KnownOrdinalWalletType.xpub, body: new TextEncoder().encode('Hello from the core'), contentType: 'text/plain;charset=utf-8' },
      {
        ...p.reads,
        transport: esploraInscribeTransport([esploraUrl()], { history: memoryWalletHistory() }),
        promptForSignedPsbt: async (unsigned) => base64.encode(p.signed(base64.decode(unsigned.base64)).toPSBT(0)),
      },
      { assetSpend: 'refuse' },
    );
    await settle();
    expect(await getStockOrdInscription(`${revealTxId}i0`)).toMatchObject({ satpoint: `${revealTxId}:0:0`, address: p.of.recipientAddress });
  });

  it('what the server accepts is on its list with the answer, and in the next block', async () => {
    const wallet = (...args: string[]) => rpc('-rpcwallet=ordpool-e2e', ...args);
    for (let round = 0; round < 3; round++) {
      const raw = rpc('createrawtransaction', '[]', JSON.stringify([{ [wallet('getnewaddress')]: 0.001 }]));
      const funded = JSON.parse(wallet('fundrawtransaction', raw, JSON.stringify({ fee_rate: 2 }))) as { hex: string };
      const txid = await postTx((JSON.parse(wallet('signrawtransactionwithwallet', funded.hex)) as { hex: string }).hex);
      expect(esploraMempoolTxids(esploraUrl())).toContain(txid);
      const block = JSON.parse(rpc('getblock', rpc('getblockhash', String(mineBlocks(1))))) as { tx: string[] };
      expect(block.tx).toContain(txid);
    }
  });
});
