import { adoptOwnSpend, scriptOnNetwork, takeOverOnce } from '../cat21-core/own-spends.js';
import type { Network } from '../network.js';
import type { HistoryTx, WalletHistoryEntry } from './wallet-history.js';
import { loadWalletHistory, type WalletHistoryStores } from './wallet-history-store.js';

/**
 * The transactions of an entry that spend its coins as far as the page knows,
 * the ones it asks the node about before it calls such a coin free again.
 *
 * `missing` and `commit-missing` stand for one round of answers, which a server
 * that lags behind gives too, so they count until `ask` has its two. A
 * reveal that is not known to be out does not count: its first coin is the
 * commit's, and its other coins stay usable until it is sent.
 */
function sentOf(entry: WalletHistoryEntry): HistoryTx[] {
  switch (entry.status) {
    case 'exported':
    case 'not-sent': return [];
    case 'commit-only':
    case 'commit-missing': return [entry.commit];
    case 'missing': return [entry.tx];
    case 'pending':
    case 'confirmed': return entry.kind === 'inscribe' ? [entry.commit, entry.reveal] : [entry.tx];
  }
}

/**
 * Let the coin list know what the wallet history holds, so that a loaded page
 * keeps the coins out that were spent before. Nothing is stored for it, and
 * the history is read once per loaded page (`takeOverOnce`). A settled entry
 * holds no signed transaction any more, so nothing comes from it.
 *
 * An entry in a block brings no change to wait for. Neither does one whose
 * payer is no address of this network, or is not known: an entry does not name
 * its network, and scripts are the same on several.
 *
 * A history that cannot be read leaves the coin list as the server gives it.
 * The page that shows the history says so.
 */
export async function adoptKeptSpends(history: WalletHistoryStores | null, network: Network): Promise<void> {
  if (history !== null) await takeOverOnce(() => takeOver(history, network));
}

async function takeOver(history: WalletHistoryStores, network: Network): Promise<void> {
  const entries = await loadWalletHistory(history).then((loaded) => loaded.entries, () => []);
  const isGone = (entry: WalletHistoryEntry) => entry.status === 'missing' || entry.status === 'commit-missing';
  // One coin has one holder: an entry the node knew when it was asked last goes before one it did not know.
  for (const entry of [...entries.filter((e) => !isGone(e)), ...entries.filter(isGone)]) {
    const bringsChange = entry.status !== 'confirmed' && entry.payer !== null && scriptOnNetwork(entry.payer, network) !== null;
    for (const { hex } of sentOf(entry)) if (hex !== null) adoptOwnSpend(hex, { bringsChange });
  }
}
