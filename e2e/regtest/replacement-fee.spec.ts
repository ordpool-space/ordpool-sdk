/**
 * `minReplacementFeeSats` against bitcoind v30.2's RBF rules.
 *
 * A fee bump replaces a signalling transaction. Core refuses the replacement
 * unless it pays the original's fee plus the incremental relay fee for its
 * own vsize (rule 4, rounded up) at a strictly higher fee rate. This spec
 * puts a real original in the mempool and asks the node about two
 * replacements of the same coin: one sat under the SDK's minimum, which the
 * node must refuse, and exactly at the minimum, which it must accept. The
 * vsizes come from the node.
 *
 * With a descendant in the mempool the replacement evicts it too: rule 3 and
 * 4 count its fee, the rate rule compares only with the original's own rate.
 * A larger replacement then shows the difference: the SDK's minimum, below
 * what a fee summed into the original's would ask, is accepted.
 */

import { describe, expect, it, beforeAll } from '@jest/globals';
import { secp256k1 } from '@noble/curves/secp256k1';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import { minReplacementFeeSats } from '../../src/cat21-fee/replacement-fee';
import { Network, toScureNetwork } from '../../src/network';
import { mineBlocks, postTx, rpc, waitForElectrsSync, waitForUtxoAt } from './regtest-helpers';

const scure = toScureNetwork(Network.Regtest);
const RBF_SEQUENCE = 0xfffffffd;

interface MempoolAccept { allowed: boolean; vsize?: number; 'reject-reason'?: string }

function testAccept(txHex: string): MempoolAccept {
  return (JSON.parse(rpc('testmempoolaccept', JSON.stringify([txHex]))) as MempoolAccept[])[0];
}

describe('replacement fee vs bitcoind v30.2 (regtest)', () => {
  const priv = secp256k1.utils.randomPrivateKey();
  const payment = btc.p2wpkh(secp256k1.getPublicKey(priv, true), scure);
  const destination = btc.p2wpkh(secp256k1.getPublicKey(secp256k1.utils.randomPrivateKey(), true), scure).address!;
  let coin: { txid: string; vout: number; value: number };

  /**
   * A spend of `from` paying `feeSats`, signalling RBF: everything to `to`,
   * or, with `extra`, also `extra` sats to a second output (a larger tx).
   */
  function spend(feeSats: number, from: { txid: string; vout: number; value: number } = coin, to = destination, extra = 0): string {
    const tx = new btc.Transaction();
    tx.addInput({
      txid: from.txid,
      index: from.vout,
      sequence: RBF_SEQUENCE,
      witnessUtxo: { script: payment.script, amount: BigInt(from.value) },
    });
    tx.addOutputAddress(to, BigInt(from.value - feeSats - extra), scure);
    if (extra > 0) tx.addOutputAddress(destination, BigInt(extra), scure);
    tx.signIdx(priv, 0, [btc.SigHash.ALL]);
    tx.finalize();
    return tx.hex;
  }

  beforeAll(async () => {
    rpc('-rpcwallet=ordpool-e2e', 'sendtoaddress', payment.address!, '0.001');
    const tip = mineBlocks(1);
    await waitForElectrsSync(tip);
    coin = await waitForUtxoAt(payment.address!, 100_000);
  });

  it('one sat under the minimum is refused, exactly the minimum is accepted', async () => {
    const ORIGINAL_FEE = 1_000;
    const original = spend(ORIGINAL_FEE);
    const originalTxid = await postTx(original);
    const originalEntry = JSON.parse(rpc('getmempoolentry', originalTxid)) as { vsize: number };

    // A P2WPKH signature is 71 or 72 bytes, so a replacement's vsize can
    // differ from the original's by one; take each candidate's vsize from the
    // node and recompute the minimum until it is stable for that vsize.
    let minimum = ORIGINAL_FEE;
    let atMinimum = spend(minimum);
    for (let i = 0; i < 5; i++) {
      const vsize = testAccept(atMinimum).vsize ?? btc.Transaction.fromRaw(hex.decode(atMinimum)).vsize;
      const next = minReplacementFeeSats({ originalFeeSats: ORIGINAL_FEE, descendantFeeSats: 0, originalVsize: originalEntry.vsize, replacementVsize: vsize });
      if (next === minimum) break;
      minimum = next;
      atMinimum = spend(minimum);
    }
    const under = spend(minimum - 1);
    const underVsize = btc.Transaction.fromRaw(hex.decode(under)).vsize;
    // The under-minimum candidate is only meaningful if its own minimum is still above its fee.
    expect(
      minReplacementFeeSats({ originalFeeSats: ORIGINAL_FEE, descendantFeeSats: 0, originalVsize: originalEntry.vsize, replacementVsize: underVsize }),
    ).toBeGreaterThan(minimum - 1);

    const underResult = testAccept(under);
    const atResult = testAccept(atMinimum);
    expect({
      under: { allowed: underResult.allowed, reason: underResult['reject-reason'] },
      at: atResult.allowed,
    }).toEqual({ under: { allowed: false, reason: 'insufficient fee' }, at: true });

    const replacementTxid = await postTx(atMinimum);
    const mempool = JSON.parse(rpc('getrawmempool')) as string[];
    expect([mempool.includes(replacementTxid), mempool.includes(originalTxid)]).toEqual([true, false]);
    const tip = mineBlocks(1);
    await waitForElectrsSync(tip);
  });

  it('with a descendant: rule 3 + 4 count its fee, the rate rule does not, and the SDK minimum is accepted', async () => {
    // The previous test confirmed its replacement; take a fresh coin.
    rpc('-rpcwallet=ordpool-e2e', 'sendtoaddress', payment.address!, '0.001');
    const funded = mineBlocks(1);
    await waitForElectrsSync(funded);
    coin = await waitForUtxoAt(payment.address!, 100_000);

    const ORIGINAL_FEE = 1_000;
    const DESCENDANT_FEE = 5_000;
    // The original pays back to our own key, so its output can carry a child.
    const original = spend(ORIGINAL_FEE, coin, payment.address!);
    const originalTxid = await postTx(original);
    const originalEntry = JSON.parse(rpc('getmempoolentry', originalTxid)) as { vsize: number };
    const child = spend(DESCENDANT_FEE, { txid: originalTxid, vout: 0, value: coin.value - ORIGINAL_FEE });
    const childTxid = await postTx(child);

    // A second output makes the replacement larger than the original, so the
    // rate rule on a summed fee would ask for more than Core does.
    const EXTRA = 10_000;
    const minFor = (vsize: number, descendantFeeSats: number, originalFeeSats = ORIGINAL_FEE): number =>
      minReplacementFeeSats({ originalFeeSats, descendantFeeSats, originalVsize: originalEntry.vsize, replacementVsize: vsize });
    let minimum = ORIGINAL_FEE + DESCENDANT_FEE;
    let atMinimum = spend(minimum, coin, destination, EXTRA);
    for (let i = 0; i < 5; i++) {
      const vsize = testAccept(atMinimum).vsize ?? btc.Transaction.fromRaw(hex.decode(atMinimum)).vsize;
      const next = minFor(vsize, DESCENDANT_FEE);
      if (next === minimum) break;
      minimum = next;
      atMinimum = spend(minimum, coin, destination, EXTRA);
    }
    const atVsize = btc.Transaction.fromRaw(hex.decode(atMinimum)).vsize;
    const under = spend(minimum - 1, coin, destination, EXTRA);
    const underResult = testAccept(under);
    const atResult = testAccept(atMinimum);
    expect({
      // What feeding the summed fee into originalFeeSats would have asked.
      summedAsksMore: minFor(atVsize, 0, ORIGINAL_FEE + DESCENDANT_FEE) > minimum,
      under: { allowed: underResult.allowed, reason: underResult['reject-reason'] },
      at: atResult.allowed,
    }).toEqual({ summedAsksMore: true, under: { allowed: false, reason: 'insufficient fee' }, at: true });

    const replacementTxid = await postTx(atMinimum);
    const mempool = JSON.parse(rpc('getrawmempool')) as string[];
    expect([mempool.includes(replacementTxid), mempool.includes(originalTxid), mempool.includes(childTxid)]).toEqual([true, false, false]);
    const tip = mineBlocks(1);
    await waitForElectrsSync(tip);
  });
});
