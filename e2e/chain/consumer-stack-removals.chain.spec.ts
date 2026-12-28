/**
 * @test-kind chain
 * Real:   bitcoind and rbitcoin of the stack the apps start (consumer-environment-bootstrap.sh)
 * Faked:  nothing
 * Proves: a transaction bitcoind drops leaves rbitcoin on that stack too, by bitcoind's report alone: no block comes,
 *         no connection is made anew and no comparison removes it; what bitcoind still has stays
 */
import { afterAll, describe, expect, it } from '@jest/globals';
import { spawnSync } from 'node:child_process';

import { e2eTimeoutMs } from '../e2e-timeout';
import { esploraMempoolTxids } from '../regtest/node-mempool';
import { mineBlocks, rpc, rpcJson, waitForEsploraSync } from '../regtest/regtest-helpers';
import { regtestWallet } from '../regtest-wallet';
import { esploraUrl, slotPrefix, SLOT_ENV } from '../stack-ports';

const wallet = `-rpcwallet=${regtestWallet()}`;
const container = `${slotPrefix(Number(process.env[SLOT_ENV]))}-consumer-rbitcoin`;

function logOf(): string {
  const { status, stdout, stderr } = spawnSync('docker', ['logs', container], { encoding: 'utf8' });
  if (status !== 0) throw new Error(stderr);
  return stdout + stderr;
}
const removedByComparison = () => logOf().match(/mempool check against .* removed [1-9].*/g) ?? [];
const listed = () => [...esploraMempoolTxids(esploraUrl())].sort();
const peerIds = () => rpcJson<Array<{ id: number }>>('getpeerinfo').map(({ id }) => id);

async function until(what: string, holds: () => boolean): Promise<void> {
  for (const end = Date.now() + e2eTimeoutMs(); !holds();) {
    if (Date.now() > end) throw new Error(`${what}: not within ${e2eTimeoutMs()} ms`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** A signed transaction that spends `coin` alone; bitcoind keeps it only while the next block is above `locktime`. */
function payment(coin: { txid: string; vout: number; amount: number }, locktime: number): string {
  const outputs = { [rpc(wallet, 'getnewaddress')]: (coin.amount - 0.0001).toFixed(8) };
  const raw = rpc('createrawtransaction', JSON.stringify([{ txid: coin.txid, vout: coin.vout }]), JSON.stringify(outputs), String(locktime));
  return rpcJson<{ hex: string }>(wallet, 'signrawtransactionwithwallet', raw).hex;
}

describe('what bitcoind drops from its mempool, on the stack of the apps', () => {
  afterAll(() => {
    process.stdout.write(logOf().split('\n').filter((line) => /core removals|mempool check/.test(line)).join('\n') + '\n');
  });

  it('leaves rbitcoin, and nothing else does', async () => {
    // Once after the start rbitcoin compares its mempool by itself, which could remove the transaction as well.
    await until('the first comparison is over', () => /mempool check against .* done/.test(logOf()));
    const tip = mineBlocks(3);
    await waitForEsploraSync(tip);
    const coins = rpcJson<Array<{ txid: string; vout: number; amount: number; confirmations: number }>>(wallet, 'listunspent')
      .sort((a, b) => b.confirmations - a.confirmations);
    const dropped = rpc('sendrawtransaction', payment(coins[0], tip));
    const kept = rpc('sendrawtransaction', payment(coins[1], 0));
    await until('rbitcoin lists both', () => listed().join() === [dropped, kept].sort().join());
    const peers = peerIds();
    const compared = removedByComparison();

    const block = rpc('getblockhash', String(tip));
    try {
      // The block that comes next is the one of the lock time again, so the first transaction has to wait and leaves.
      rpc('invalidateblock', block);
      expect(rpcJson<string[]>('getrawmempool')).toEqual([kept]);
      await until(`rbitcoin drops ${dropped}`, () => !listed().includes(dropped));
      expect(listed()).toEqual([kept]);
      expect(peerIds()).toEqual(peers);
      expect(removedByComparison()).toEqual(compared);
    } finally {
      rpc('reconsiderblock', block);
    }
  });
});
