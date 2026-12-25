/**
 * Waiting until bitcoind knows every transaction the Esplora server has accepted.
 *
 * rbitcoin is a node of its own: it answers `POST /tx` as soon as the
 * transaction is in ITS mempool and hands it to bitcoind over the peer
 * connection afterwards. A block mined in between does not contain it. electrs
 * asks bitcoind itself, so there both sides know the transaction at once.
 */
import { execFileSync } from 'node:child_process';

export interface NodeMempoolTarget {
  /** The txids the Esplora server lists as unconfirmed. */
  accepted: () => string[];
  /** The txids in bitcoind's mempool. */
  known: () => string[];
  timeoutMs: number;
  /** Pause between two polls; 50 ms unless a spec passes less. */
  pollMs?: number;
}

/**
 * Blocks until bitcoind knows everything the server has accepted; on timeout
 * the error names what is missing. A transaction already mined that the server
 * still lists is waited for too: it leaves the list with its block.
 * Synchronous, because mining is.
 */
export function waitForNodeMempool({ accepted, known, timeoutMs, pollMs = 50 }: NodeMempoolTarget): void {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const listed = accepted();
    const here = new Set(listed.length === 0 ? [] : known());
    const missing = listed.filter((txid) => !here.has(txid));
    if (missing.length === 0) return;
    if (Date.now() >= deadline) {
      throw new Error(`bitcoind does not know what the Esplora server accepted, after ${timeoutMs}ms: ${missing.join(', ')}`);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pollMs);
  }
}

/** The txids an Esplora server lists as unconfirmed, read synchronously. */
export function esploraMempoolTxids(esploraUrl: string): string[] {
  return JSON.parse(execFileSync('curl', ['-sS', '--fail', '--max-time', '10', `${esploraUrl}/mempool/txids`], { encoding: 'utf8' })) as string[];
}
