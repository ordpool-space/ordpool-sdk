import { type TxFailureFieldsSet, describeTxFailure, resendFailure } from '../cat21-broadcast/tx-failure-message.js';
import { rememberOwnSpend, startSending } from '../cat21-core/own-spends.js';
import { packageState, type InscribeBroadcastTransport } from '../inscribe/inscribe-package-broadcast.js';
import { errorMessage } from '../wallet/wallet-error.js';
import type { HistoryNodePorts } from './check-history-entry.js';
import { historyEntryTxid, type HistoryTx, type WalletHistoryEntry } from './wallet-history.js';
import { loadWalletHistory, refreshWalletHistory, type WalletHistoryRefresh, type WalletHistoryStores } from './wallet-history-store.js';

export interface ResentHistoryEntry extends WalletHistoryRefresh {
  /** Why it did not go out, as the failure fields every operation uses; null when the node has it. */
  failure: TxFailureFieldsSet | null;
}

/**
 * Send a kept entry's signed transaction again, byte for byte, when the person
 * asks for it, then refresh the history. The wallet is not needed.
 *
 * An inscribe goes out as a pair and only after the node accepted both in a dry
 * run. Whether it worked is what the refresh finds; a refusal because the node
 * has the transaction already is a success too.
 */
export async function resendFromWalletHistory(
  stores: WalletHistoryStores,
  txid: string,
  node: HistoryNodePorts,
  packages: Pick<InscribeBroadcastTransport, 'testPackage' | 'submitPackage'>,
): Promise<ResentHistoryEntry> {
  const entry = (await loadWalletHistory(stores)).entries.find((e) => historyEntryTxid(e) === txid);
  if (!entry) throw new Error(`the history has no entry for ${txid}`);
  const txs = entry.kind === 'cat-mint' ? [entry.tx] : [entry.commit, entry.reveal];
  // Held until the refresh has found out what the node has, and that is kept.
  const { taken, end } = startSending(...txs.flatMap((tx) => tx.hex ?? []));
  try {
    const { refused, accepted } = taken !== null
      ? { refused: `txn-mempool-conflict: ${taken} is spent by another transaction sent from this page`, accepted: [] }
      : await send(entry, node, packages).catch((err: unknown): Sent => ({ refused: errorMessage(err), accepted: [] }));
    const refreshed = await refreshWalletHistory(stores, node);
    const finding = refreshed.checked[txid]?.finding ?? 'confirmed';
    const isKnown = refused !== null && describeTxFailure(refused).code === 'already-sent';
    const out = finding === 'waiting' || finding === 'confirmed' || finding === 'commit-only' || isKnown;
    // A node that knows one of a pair knows the commit: it takes the reveal only with it.
    const [first, second] = txs;
    const has = [...accepted, ...(out ? [first] : []), ...(second && (finding === 'waiting' || finding === 'confirmed') ? [second] : [])];
    for (const tx of has) if (tx.hex !== null) rememberOwnSpend(tx.hex);
    return { ...refreshed, failure: out ? null : resendFailure(refused ?? refreshed.checked[txid]?.reason ?? 'the node does not know the transaction after it was sent') };
  } finally {
    end();
  }
}

/** `refused`: null when it was handed over, otherwise the reason. `accepted`: what the node took. */
interface Sent {
  refused: string | null;
  accepted: HistoryTx[];
}

async function send(entry: WalletHistoryEntry, node: HistoryNodePorts, packages: Pick<InscribeBroadcastTransport, 'testPackage' | 'submitPackage'>): Promise<Sent> {
  const txs = entry.kind === 'cat-mint' ? [entry.tx] : [entry.commit, entry.reveal];
  const pair = txs.map(signedHex);
  if (entry.kind === 'cat-mint') {
    await node.sendTransaction(pair[0]);
    return { refused: null, accepted: txs };
  }
  const checks = await packages.testPackage(pair);
  // A commit the node has already is not refused: the refresh sends its reveal.
  const refused = checks.filter((c) => c.allowed !== true).map((c) => c['reject-reason']).filter(Boolean);
  if (checks.length !== pair.length || checks.some((c) => c.allowed !== true)) return { refused: refused.join('; ') || 'not validated', accepted: [] };
  const outcomes = await packages.submitPackage(pair);
  const errors = outcomes.flatMap((o) => (o.kind === 'failed' ? [o.body] : Object.values(o.result['tx-results'] ?? {}).flatMap((r) => r.error ?? [])));
  const state = packageState(outcomes, entry.commit.txid, entry.reveal.txid);
  return { refused: errors.join('; ') || null, accepted: state === 'both' ? txs : state === 'commit-only' ? [entry.commit] : [] };
}

function signedHex({ txid, hex }: HistoryTx): string {
  if (hex === null) throw new Error(`the history does not hold the signed transaction ${txid}`);
  return hex;
}
