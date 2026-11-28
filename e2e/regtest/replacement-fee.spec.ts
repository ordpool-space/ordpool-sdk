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

  /** A one-in, one-out spend of `coin` paying `feeSats`, signalling RBF. */
  function spend(feeSats: number): string {
    const tx = new btc.Transaction();
    tx.addInput({
      txid: coin.txid,
      index: coin.vout,
      sequence: RBF_SEQUENCE,
      witnessUtxo: { script: payment.script, amount: BigInt(coin.value) },
    });
    tx.addOutputAddress(destination, BigInt(coin.value - feeSats), scure);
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
      const next = minReplacementFeeSats({ originalFeeSats: ORIGINAL_FEE, originalVsize: originalEntry.vsize, replacementVsize: vsize });
      if (next === minimum) break;
      minimum = next;
      atMinimum = spend(minimum);
    }
    const under = spend(minimum - 1);
    const underVsize = btc.Transaction.fromRaw(hex.decode(under)).vsize;
    // The under-minimum candidate is only meaningful if its own minimum is still above its fee.
    expect(
      minReplacementFeeSats({ originalFeeSats: ORIGINAL_FEE, originalVsize: originalEntry.vsize, replacementVsize: underVsize }),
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
});
