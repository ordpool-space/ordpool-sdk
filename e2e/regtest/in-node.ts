import { e2eTimeoutMs } from '../e2e-timeout';
import { rpc } from './regtest-helpers';

/**
 * Resolves once bitcoind holds `txid` in its mempool. electrs hands a sent
 * transaction to bitcoind itself; rbitcoin checks it on its own and passes it on
 * over p2p, so a block mined or a coin picked right after the send could miss it.
 */
export async function inNode(txid: string): Promise<void> {
  const deadline = Date.now() + e2eTimeoutMs();
  while (!(JSON.parse(rpc('getrawmempool')) as string[]).includes(txid)) {
    if (Date.now() > deadline) throw new Error(`bitcoind never got ${txid}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}
