/**
 * A cat coin spent on the regtest stack, read through the real coin read
 * (stock ord, cat21-ord, electrs' outspend): while the spending transaction
 * waits in the mempool only electrs knows, after a block ord knows too, and
 * both times the coin is refused as 'outpoint-spent' with the action's
 * sentence. Before it is spent the same read lets it through.
 */

import { beforeAll, describe, expect, it } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import * as btc from '@scure/btc-signer';
import { randomBytes } from 'node:crypto';

import { assertCatUtxoMovable, OUTPOINT_SPENT_SENTENCES, readBidAcceptContent, type CatUtxoContentPort } from '../../src/cat21-core/cat-utxo-content';
import { inspectCatUtxoViaOrd } from '../../src/cat21-ord/inspect-cat-utxo';
import { Network, toScureNetwork } from '../../src/network';
import { SCAN_WITHOUT_PALINDROMES } from '../../src/testing/content-scan';
import {
  ELECTRS_URL,
  ORD_STOCK_URL,
  ORD_URL,
  mineBlocks,
  postTx,
  seedCatCoin,
  waitForElectrsSync,
  waitForOrdReady,
  waitForOrdStockReady,
  waitForOrdStockSync,
  waitForOrdSync,
} from './regtest-helpers';

const scure = toScureNetwork(Network.Regtest);
const port: CatUtxoContentPort = {
  inspectCatUtxo: (o) => inspectCatUtxoViaOrd(o, { ordApiUrl: ORD_STOCK_URL, cat21OrdApiUrl: ORD_URL, esploraApiUrl: ELECTRS_URL, contentScan: SCAN_WITHOUT_PALINDROMES }),
};

/** Whether electrs reports `outpoint` spent, in the mempool or a block. */
async function electrsSaysSpent(outpoint: string): Promise<boolean> {
  const [txid, vout] = outpoint.split(':');
  const res = await fetch(`${ELECTRS_URL}/tx/${txid}/outspend/${vout}`);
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
    // electrs has the spender in its mempool before the read below.
    for (let i = 0; !(await electrsSaysSpent(outpoint)); i++) {
      if (i > 200) throw new Error(`electrs never reported ${outpoint} spent`);
      await new Promise((r) => setTimeout(r, 100));
    }
    const inMempool = {
      content: await port.inspectCatUtxo(outpoint).then(({ spent, spentInMempool }) => ({ spent, spentInMempool })),
      transfer: await refusalOf(assertCatUtxoMovable(port, outpoint, 'transfer')),
      accept: await refusalOf(readBidAcceptContent(port, outpoint, 'accept')),
    };

    const tip = mineBlocks(1);
    await waitForElectrsSync(tip);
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
