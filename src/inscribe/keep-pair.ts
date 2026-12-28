import { coinsOf } from '../history/check-history-entry.js';
import { readWalletHistory, type InscribeHistoryEntry } from '../history/wallet-history.js';
import { recordWalletHistory, type WalletHistoryStorage } from '../history/wallet-history-store.js';
import type { SignedFor } from './inscribe-package-broadcast.js';

/** The two signed transactions of an inscribe. */
export interface KeptPair {
  readonly commit: { readonly txid: string; readonly hex: string };
  readonly reveal: { readonly txid: string; readonly hex: string };
}

/** What a stored pair says beside its transactions. */
export type KeptFor = Pick<SignedFor, 'inscriptionCount' | 'recipients' | 'payer' | 'ordinalsAddress' | 'contentId' | 'oneTimeKey'>;

/** Adds a pair to the wallet history, with its one-time key. Rejects when the browser cannot keep it. */
export function keepPair(storage: WalletHistoryStorage, whose: KeptFor, { commit, reveal }: KeptPair): Promise<void> {
  const { inscriptionCount, recipients, payer, ordinalsAddress, contentId, oneTimeKey } = whose;
  const ids = Array.from({ length: inscriptionCount }, (_, i) => `${reveal.txid}i${i}`);
  const entry: InscribeHistoryEntry = {
    v: 2, kind: 'inscribe', createdAt: Date.now(), recipients: [...new Set(recipients)], payer, ordinalsAddress, commit, reveal,
    inscriptionIds: ids, commitInputs: coinsOf(commit), status: 'pending', oneTimeKey,
    ...(contentId === undefined ? {} : { contentId }),
  };
  return recordWalletHistory(storage, entry);
}

/**
 * The same for a pair the browser could not keep before it went out, as a
 * function that knows the key and shows it to nobody. An entry that is there
 * with its key stays as it is: it can be an export the person never sent.
 */
export function pairKeeper(storage: WalletHistoryStorage, whose: KeptFor): (pair: KeptPair) => Promise<void> {
  return async (pair) => {
    const stored = readWalletHistory(await storage.load());
    if (stored.some((e) => e.kind === 'inscribe' && e.commit.txid === pair.commit.txid && e.oneTimeKey !== undefined)) return;
    await keepPair(storage, whose, pair);
  };
}
