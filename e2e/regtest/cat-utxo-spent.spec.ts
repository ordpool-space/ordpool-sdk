/**
 * A cat coin spent on the regtest stack, read through the real coin read
 * (stock ord, cat21-ord, esplora' outspend): while the spending transaction
 * waits in the mempool and after a block, told apart by esplora, and both
 * times the coin is refused as 'outpoint-spent' with the action's
 * sentence. Before it is spent the same read lets it through.
 *
 * A coin no server can be asked about is confirmed as unread and signed; when
 * a block already spent it, the node refuses the transfer and nothing goes out.
 *
 * A cat on its way to somebody is not sent a second time by a page that was
 * loaded again: the coin read says that it is spent, and nothing is signed.
 */

import { beforeAll, describe, expect, it } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { randomBytes } from 'node:crypto';

import { assertCatUtxoMovable, OUTPOINT_SPENT_SENTENCES, readBidAcceptContent, type CatUtxoContentPort } from '../../src/cat21-core/cat-utxo-content';
import { broadcastVia } from '../../src/cat21-broadcast/broadcast-response';
import { COIN_SPENT_SENTENCES } from '../../src/cat21-broadcast/tx-failure-message';
import { forgetOwnSpendsForTests } from '../../src/cat21-core/own-spends';
import { esploraTxStatus } from '../../src/inscribe/inscribe-history';
import { Cat21TransferOrchestrator } from '../../src/cat21-transfer/cat21-transfer-orchestrator';
import { inspectCatUtxoViaOrd } from '../../src/cat21-ord/inspect-cat-utxo';
import { Network, toScureNetwork } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';
import {
  esploraUrl,
  ordStockUrl,
  ordUrl,
  fundCommonSats,
  getUtxos,
  mineBlocks,
  postTx,
  seedCatCoin,
  waitForEsploraSync,
  waitForOrdReady,
  waitForOrdStockReady,
  waitForOrdStockSync,
  waitForOrdSync,
} from './regtest-helpers';
import { openSendsWithoutNode } from '../../src/testing/open-sends';

const scure = toScureNetwork(Network.Regtest);
const port: CatUtxoContentPort = {
  inspectCatUtxo: (o) => inspectCatUtxoViaOrd(o, { ordApiUrl: ordStockUrl(), cat21OrdApiUrl: ordUrl(), esploraApiUrl: esploraUrl(), contentScan: SCAN_WITHOUT_PALINDROMES }),
};

/** Whether esplora reports `outpoint` spent, in the mempool or a block. */
async function esploraSaysSpent(outpoint: string): Promise<boolean> {
  const [txid, vout] = outpoint.split(':');
  const res = await fetch(`${esploraUrl()}/tx/${txid}/outspend/${vout}`);
  return res.ok && ((await res.json()) as { spent?: boolean }).spent === true;
}

const refusalOf = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string | null; userMessage?: string }) => ({ code: e.code, userMessage: e.userMessage }));

describe('a cat coin spent on regtest is refused by the real coin read', () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  it('read before it is spent, in the mempool, and after a block', async () => {
    const priv = sha256(randomBytes(32));
    const holder = btc.p2wpkh(secp256k1.getPublicKey(priv, true), scure);
    const elsewhere = btc.p2wpkh(secp256k1.getPublicKey(sha256(randomBytes(32)), true), scure).address!;
    const seeded = await seedCatCoin({ ordinalsAddress: holder.address!, valueSats: 10_000 });
    const outpoint = `${seeded.txid}:${seeded.vout}`;
    const before = await assertCatUtxoMovable(port, outpoint, 'transfer');

    // Spend the cat coin with the holder's key.
    const tx = new btc.Transaction();
    tx.addInput({ txid: seeded.txid, index: seeded.vout, witnessUtxo: { script: holder.script, amount: BigInt(seeded.value) } });
    tx.addOutputAddress(elsewhere, BigInt(seeded.value - 1_000), scure);
    tx.signIdx(priv, 0);
    tx.finalize();
    await postTx(tx.hex);
    // esplora has the spender in its mempool before the read below.
    for (let i = 0; !(await esploraSaysSpent(outpoint)); i++) {
      if (i > 200) throw new Error(`esplora never reported ${outpoint} spent`);
      await new Promise((r) => setTimeout(r, 100));
    }
    const inMempool = {
      content: await port.inspectCatUtxo(outpoint).then(({ spent, spentInMempool }) => ({ spent, spentInMempool })),
      transfer: await refusalOf(assertCatUtxoMovable(port, outpoint, 'transfer')),
      accept: await refusalOf(readBidAcceptContent(port, outpoint, 'accept')),
    };

    const tip = mineBlocks(1);
    await waitForEsploraSync(tip);
    await waitForOrdSync(tip);
    await waitForOrdStockSync(tip);
    const inBlock = {
      content: await port.inspectCatUtxo(outpoint).then(({ spent, spentInMempool }) => ({ spent, spentInMempool })),
      createBid: await refusalOf(assertCatUtxoMovable(port, outpoint, 'create-bid')),
    };

    expect({ before: { spent: before.spent, cat: before.assets.map((a) => a.kind) }, inMempool, inBlock }).toEqual({
      before: { spent: false, cat: ['cat'] },
      inMempool: {
        content: { spent: true, spentInMempool: true },
        transfer: { code: 'outpoint-spent', userMessage: OUTPOINT_SPENT_SENTENCES.transfer },
        accept: { code: 'outpoint-spent', userMessage: OUTPOINT_SPENT_SENTENCES.accept },
      },
      inBlock: {
        content: { spent: true, spentInMempool: undefined },
        createBid: { code: 'outpoint-spent', userMessage: OUTPOINT_SPENT_SENTENCES['create-bid'] },
      },
    });
  }, 600_000);
});

describe('a cat coin no server can be asked about', () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  /** Nothing listens on this port: every read of the coin fails, as with all servers down. */
  const NOBODY = 'http://127.0.0.1:1';
  const unreachable: CatUtxoContentPort = {
    inspectCatUtxo: (o) => inspectCatUtxoViaOrd(o, { ordApiUrl: NOBODY, cat21OrdApiUrl: NOBODY, esploraApiUrl: NOBODY, contentScan: SCAN_WITHOUT_PALINDROMES }),
  };

  it('confirmed as unread and spent in a block: the node refuses the transfer, nothing goes out, and the page says the coin is spent', async () => {
    const keys = [sha256(randomBytes(32)), sha256(randomBytes(32))];
    const payment = btc.p2wpkh(secp256k1.getPublicKey(keys[0], true), scure);
    const ordinalsKey = schnorr.getPublicKey(keys[1]);
    const holder = btc.p2tr(ordinalsKey, undefined, scure);
    const newAddress = () => btc.p2wpkh(secp256k1.getPublicKey(sha256(randomBytes(32)), true), scure).address!;
    const recipient = newAddress();
    const elsewhere = newAddress();
    const seeded = await seedCatCoin({ ordinalsAddress: holder.address!, valueSats: 10_000 });
    await fundCommonSats(payment.address!, 0.001);

    const earlier = new btc.Transaction();
    earlier.addInput({ txid: seeded.txid, index: seeded.vout, tapInternalKey: ordinalsKey, witnessUtxo: { script: holder.script, amount: BigInt(seeded.value) } });
    earlier.addOutputAddress(elsewhere, BigInt(seeded.value - 1_000), scure);
    earlier.signIdx(keys[1], 0);
    earlier.finalize();
    await postTx(earlier.hex);
    await waitForEsploraSync(mineBlocks(1));

    const sent: string[] = [];
    const post = broadcastVia((body) => fetch(`${esploraUrl()}/tx`, { method: 'POST', body }));
    const o = new Cat21TransferOrchestrator({
      openSends: openSendsWithoutNode(),
      history: null,
      getUtxos, scan: { classify: async () => 'clean' }, catUtxoContent: unreachable, network: Network.Regtest, fundingTopology: 'derive', txStatus: esploraTxStatus([esploraUrl()]),
      broadcast: (txHex) => { sent.push(btc.Transaction.fromRaw(hex.decode(txHex)).id); return post(txHex); },
    });
    const settled = (pred: (s: ReturnType<typeof o.getSnapshot>) => boolean) => new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no answer; last state ${o.getSnapshot().state}, ${o.getSnapshot().errorMessage}`)), 60_000);
      o.subscribe((s) => { if (pred(s)) { clearTimeout(timer); resolve(); } });
    });
    await o.setWallet({
      type: KnownOrdinalWalletType.xpub,
      paymentAddress: payment.address!, paymentPublicKey: hex.encode(secp256k1.getPublicKey(keys[0], true)),
      ordinalsAddress: holder.address!, ordinalsPublicKey: hex.encode(ordinalsKey),
    });
    o.setCatUtxo({ txid: seeded.txid, vout: seeded.vout, value: seeded.value, catNumber: seeded.cat.catNumber, catId: seeded.txid });
    o.setRecipientAddress(recipient);
    o.setFeeRate(2);
    await settled((s) => s.assetConsentRequest !== null);
    const asked = o.getSnapshot();
    o.setAssetConsents([{ token: asked.assetConsentRequest!.token }]);
    await settled((s) => s.previewUpToDate && s.simulation !== null);

    const signsBoth = async (unsigned: { base64: string }) => {
      const tx = btc.Transaction.fromPSBT(base64.decode(unsigned.base64));
      for (let i = 0; i < tx.inputsLength; i++) {
        const script = tx.getInput(i).witnessUtxo?.script;
        if (script && hex.encode(script) === hex.encode(holder.script)) tx.updateInput(i, { tapInternalKey: ordinalsKey }, true);
      }
      for (const key of keys) tx.sign(key, [btc.SigHash.DEFAULT, btc.SigHash.ALL]);
      tx.finalize();
      return base64.encode(tx.toPSBT());
    };
    await expect(o.transfer(signsBoth)).rejects.toThrow(COIN_SPENT_SENTENCES.transfer);

    const after = o.getSnapshot();
    expect({ asked: [asked.userMessage, asked.assetConsentGiven], after: [after.state, after.failureCode, after.userMessage, after.successTxId] }).toEqual({
      asked: ['This coin could not be read, so we cannot say what is on it. Try again, or confirm below.', false],
      after: ['error', 'transfer-coin-spent', COIN_SPENT_SENTENCES.transfer, null],
    });
    // The one transaction handed over is unknown to the node, and the recipient has nothing.
    expect(sent).toHaveLength(1);
    expect((await fetch(`${esploraUrl()}/tx/${sent[0]}`)).status).toBe(404);
    expect(await getUtxos(recipient)).toEqual([]);
  }, 600_000);
});

describe('a cat that is on its way', () => {
  beforeAll(async () => {
    await waitForOrdReady();
    await waitForOrdStockReady();
  });

  it('a page loaded again does not send it a second time, at a higher fee rate either', async () => {
    const [payKey, catKey] = [sha256(randomBytes(32)), sha256(randomBytes(32))];
    const newAddress = () => btc.p2wpkh(secp256k1.getPublicKey(sha256(randomBytes(32)), true), scure).address!;
    const payment = btc.p2wpkh(secp256k1.getPublicKey(payKey, true), scure);
    const catPublicKey = schnorr.getPublicKey(catKey);
    const holder = btc.p2tr(catPublicKey, undefined, scure);
    const seeded = await seedCatCoin({ ordinalsAddress: holder.address!, valueSats: 10_000 });
    await fundCommonSats(payment.address!, 0.001);
    await fundCommonSats(payment.address!, 0.0012);

    const sent: string[] = [];
    let signatures = 0;
    const post = broadcastVia((body) => fetch(`${esploraUrl()}/tx`, { method: 'POST', body }));
    const transferTo = async (recipient: string, feeRate: number) => {
      forgetOwnSpendsForTests();
      const o = new Cat21TransferOrchestrator({
        openSends: openSendsWithoutNode(),
        history: null, getUtxos, scan: { classify: async () => 'clean' }, catUtxoContent: port, network: Network.Regtest, fundingTopology: 'derive', txStatus: esploraTxStatus([esploraUrl()]),
        broadcast: async (txHex) => { const txid = await post(txHex); sent.push(txid); return txid; },
      });
      await o.setWallet({
        type: KnownOrdinalWalletType.xpub, paymentAddress: payment.address!, paymentPublicKey: hex.encode(secp256k1.getPublicKey(payKey, true)),
        ordinalsAddress: holder.address!, ordinalsPublicKey: hex.encode(catPublicKey),
      });
      o.setCatUtxo({ txid: seeded.txid, vout: seeded.vout, value: seeded.value, catNumber: seeded.cat.catNumber, catId: seeded.txid });
      o.setRecipientAddress(recipient);
      o.setFeeRate(feeRate);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no answer; last state ${JSON.stringify(o.getSnapshot(), (_, v) => (typeof v === 'bigint' ? String(v) : v))}`)), 60_000);
        o.subscribe((s) => { if (s.previewUpToDate && (s.simulation !== null || s.userMessage !== null)) { clearTimeout(timer); resolve(); } });
      });
      const { state, failureCode, userMessage } = o.getSnapshot();
      const done = await o.transfer(async (unsigned) => {
        signatures++;
        const tx = btc.Transaction.fromPSBT(base64.decode(unsigned.base64));
        for (let i = 0; i < tx.inputsLength; i++) {
          if (hex.encode(tx.getInput(i).witnessUtxo!.script) === hex.encode(holder.script)) tx.updateInput(i, { tapInternalKey: catPublicKey }, true);
        }
        for (const key of [payKey, catKey]) tx.sign(key, [btc.SigHash.DEFAULT, btc.SigHash.ALL]);
        tx.finalize();
        return base64.encode(tx.toPSBT());
      }).then(() => true, () => false);
      return { state, failureCode, userMessage, done };
    };

    const [first, other] = [newAddress(), newAddress()];
    expect(await transferTo(first, 2)).toMatchObject({ state: 'ready', userMessage: null, done: true });
    expect(await transferTo(other, 20)).toEqual({ state: 'error', failureCode: 'outpoint-spent', userMessage: OUTPOINT_SPENT_SENTENCES.transfer, done: false });
    await waitForEsploraSync(mineBlocks(1));
    expect({ signatures, sent: sent.length, first: (await getUtxos(first)).map((c) => c.value), other: await getUtxos(other) }).toEqual({ signatures: 1, sent: 1, first: [seeded.value], other: [] });
  }, 600_000);
});
