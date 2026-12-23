import type {
  InscribeBroadcastTransport,
  PackageAcceptResult,
  PackageSubmitOutcome,
} from '../inscribe/inscribe-package-broadcast.js';
import { readWalletHistory, type WalletHistoryEntry } from '../history/wallet-history.js';
import type { WalletHistoryStores } from '../history/wallet-history-store.js';
import { pageQueue } from '../inscribe/inscribe-history.js';
import { txidOf } from '../inscribe/wire-txid.js';

/** A wallet history in memory, for specs; `entries` is what is stored now. */
export function memoryWalletHistory(): WalletHistoryStores & { readonly entries: WalletHistoryEntry[] } {
  let entries: WalletHistoryEntry[] = [];
  const exclusive = pageQueue();
  return { get entries() { return entries; }, storage: { load: () => entries, save: (history) => { entries = readWalletHistory(history); }, exclusive }, earlier: null };
}

/**
 * A transport for SDK specs that accepts everything and records what reached
 * it. Its answers have the shape electrs returns for `POST /txs/test` and
 * `POST /txs/package` (captured from bitcoind v30.2 behind ordpool-electrs), so
 * the code under test parses the same fields it parses in production.
 *
 * `submitted` is the flat list of hexes the package carried, in order, so a
 * spec reads `submitted[0]` as the commit and `submitted[1]` as the reveal.
 * `calls` lists every method hit, for asserting that nothing was sent.
 * `history` holds what the SDK kept before sending.
 */
export interface RecordingInscribeTransport extends InscribeBroadcastTransport {
  readonly submitted: string[];
  readonly calls: string[];
  readonly history: ReturnType<typeof memoryWalletHistory>;
}

export function recordingInscribeTransport(options: {
  /** Have `testmempoolaccept` refuse the last transaction with this reason. */
  refuseLast?: string;
} = {}): RecordingInscribeTransport {
  const submitted: string[] = [];
  const calls: string[] = [];
  return {
    history: memoryWalletHistory(),
    submitted,
    calls,
    async testPackage(hexes): Promise<PackageAcceptResult[]> {
      calls.push('testPackage');
      return hexes.map((h, i) => {
        const txid = txidOf(h);
        const refused = options.refuseLast !== undefined && i === hexes.length - 1;
        return {
          txid,
          wtxid: txid,
          allowed: !refused,
          'reject-reason': refused ? options.refuseLast ?? null : null,
        };
      });
    },
    async submitPackage(hexes): Promise<PackageSubmitOutcome[]> {
      calls.push('submitPackage');
      submitted.push(...hexes);
      const txResults: Record<string, { txid: string; error: null }> = {};
      for (const h of hexes) {
        const txid = txidOf(h);
        txResults[txid] = { txid, error: null };
      }
      return [{ endpoint: 'recording', kind: 'result', result: { package_msg: 'success', 'tx-results': txResults } }];
    },
    async sendTransaction(h): Promise<string> {
      calls.push('sendTransaction');
      return txidOf(h);
    },
    txStatus: async () => 'missing',
  };
}
