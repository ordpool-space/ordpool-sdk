/**
 * Storing and refreshing the wallet history.
 *
 * A page has one list under a key of its own. Beside it there can be the list
 * of `InscribeHistoryRecord`s under another key (`earlier`). An unconfirmed
 * record stays there and is only read, checked and sent from there, so a page
 * that knows nothing but records still finds it. Once it is in a block it moves
 * over as a small entry: saved here first, then removed there.
 */
import { errorMessage } from '../wallet/wallet-error.js';
import { readInscribeHistory, unreadableInscribeEntries, type InscribeHistoryRecord, type InscribeHistoryStorage } from '../inscribe/inscribe-history.js';
import { checkHistoryEntry, type CheckedHistoryEntry, type HistoryNodePorts } from './check-history-entry.js';
import {
  addToWalletHistory, historyEntryTxid, isSettledEntry, readWalletHistory, unreadableWalletHistoryEntries, withoutOneTimeKey, type InscribeHistoryEntry, type WalletHistoryEntry,
} from './wallet-history.js';

/** Where a page keeps the list. `browserInscribeHistory` makes one over a browser storage. */
export type WalletHistoryStorage = InscribeHistoryStorage;

export interface WalletHistoryStores {
  storage: WalletHistoryStorage;
  /** The list of `InscribeHistoryRecord`s under a key of its own, or null when the page never kept one. */
  earlier: InscribeHistoryStorage | null;
}

export interface WalletHistoryRefresh {
  /** Both lists as one, newest first. */
  entries: WalletHistoryEntry[];
  /** What the node said, by `historyEntryTxid`. A settled entry is not asked for and has none. */
  checked: Record<string, Pick<CheckedHistoryEntry, 'finding' | 'reason'>>;
  /**
   * How many stored values are no entries; they stay stored. Only the number,
   * because such a value may hold a one-time key anywhere in it.
   */
  unreadable: number;
  /** Why the result could not be saved, null when it was. What was found out and sent holds either way. */
  saveError: string | null;
}

/** A record as an entry. Who paid and where it goes is not in a record. */
export function entryOfRecord(record: InscribeHistoryRecord): InscribeHistoryEntry {
  const { createdAt, commit, reveal, inscriptionIds, status } = record;
  return { v: 2, kind: 'inscribe', createdAt, recipients: [], payer: null, commit, reveal, inscriptionIds, commitInputs: null, status };
}

/** Both stored lists as one, newest first, without asking the node. No one-time key is in what it returns. */
export async function loadWalletHistory(stores: WalletHistoryStores): Promise<Pick<WalletHistoryRefresh, 'entries' | 'unreadable'>> {
  const { entries, unreadable } = await loadStored(stores);
  return { entries: entries.map((e) => withoutOneTimeKey(e)), unreadable };
}

async function loadStored(stores: WalletHistoryStores): Promise<Pick<WalletHistoryRefresh, 'entries' | 'unreadable'>> {
  const [own, earlier] = [await stores.storage.load(), await stores.earlier?.load()];
  return {
    entries: joined(readWalletHistory(own), readInscribeHistory(earlier)),
    unreadable: unreadableWalletHistoryEntries(own).length + unreadableInscribeEntries(earlier).length,
  };
}

/**
 * Add one entry, or replace the one for the same transaction. Rejects when the
 * storage has no room for it next to the entries that are still needed, and
 * when it does not give back what it was given: what is not kept must not be
 * sent or handed out.
 */
export async function recordWalletHistory(storage: WalletHistoryStorage, entry: WalletHistoryEntry): Promise<void> {
  return storage.exclusive(async () => {
    const before = await storage.load();
    const next = addToWalletHistory(readWalletHistory(before), entry);
    await saveMakingRoom(storage, next, unreadableWalletHistoryEntries(before));
    const same = (e: WalletHistoryEntry) => historyEntryTxid(e) === historyEntryTxid(entry);
    const kept = readWalletHistory(await storage.load()).find(same);
    // Read through the same reader on both sides, so the order of the fields does not matter.
    if (!kept || JSON.stringify(kept) !== JSON.stringify(readWalletHistory(next.filter(same))[0])) {
      throw new Error('the storage does not return the entry it was given');
    }
  });
}

/** Take one entry off the list, on the person's request. */
export async function removeFromWalletHistory(stores: WalletHistoryStores, txid: string): Promise<void> {
  return exclusiveOnBoth(stores, async () => {
    const own = await stores.storage.load();
    const entries = readWalletHistory(own);
    if (entries.some((e) => historyEntryTxid(e) === txid)) {
      await stores.storage.save([...entries.filter((e) => historyEntryTxid(e) !== txid), ...unreadableWalletHistoryEntries(own)]);
    }
    const old = await stores.earlier?.load();
    const records = readInscribeHistory(old);
    if (records.some((r) => r.commit.txid === txid)) {
      await stores.earlier?.save([...records.filter((r) => r.commit.txid !== txid), ...unreadableInscribeEntries(old)]);
    }
  });
}

/**
 * Ask the node about every entry of both lists that is not settled, send what is
 * missing (`checkHistoryEntry`) and save the outcome.
 *
 * The checks take time and another tab may write meanwhile, so the outcome goes
 * into the lists as they are stored afterwards, read and saved in one
 * `exclusive` that no question to the node is part of. An entry written in between
 * keeps what it says there, unless its transaction was seen in a block.
 */
export async function refreshWalletHistory(stores: WalletHistoryStores, ports: HistoryNodePorts): Promise<WalletHistoryRefresh> {
  const outcomes = new Map<string, { asked: WalletHistoryEntry; outcome: CheckedHistoryEntry }>();
  for (const asked of (await loadStored(stores)).entries) {
    if (!isSettledEntry(asked)) outcomes.set(historyEntryTxid(asked), { asked, outcome: await checkHistoryEntry(asked, ports) });
  }
  const checked = Object.fromEntries([...outcomes].map(([txid, { outcome: { finding, reason } }]) => [txid, { finding, ...(reason === undefined ? {} : { reason }) }]));
  /** The entry after its check, null when it is dropped. */
  const after = (stored: WalletHistoryEntry): WalletHistoryEntry | null => {
    const found = outcomes.get(historyEntryTxid(stored));
    if (!found) return stored;
    const unchanged = found.asked.createdAt === stored.createdAt && found.asked.status === stored.status && backOf(found.asked) === backOf(stored);
    return unchanged || found.outcome.finding === 'confirmed' ? found.outcome.entry : stored;
  };

  return exclusiveOnBoth(stores, async () => {
    const own = await stores.storage.load();
    const old = await stores.earlier?.load();
    const unreadable = { own: unreadableWalletHistoryEntries(own), old: unreadableInscribeEntries(old) };
    const records = readInscribeHistory(old).map((record) => ({ record, entry: after(entryOfRecord(record)) }));
    const moving = records.flatMap(({ entry }) => (entry && isSettledEntry(entry) ? [entry] : []));
    const staying = records.flatMap(({ record, entry }) => (entry && !isSettledEntry(entry) ? [{ ...record, status: entry.status as InscribeHistoryRecord['status'] }] : []));
    let entries = withoutSpentKeys(readWalletHistory(own).flatMap((stored) => {
      const entry = after(stored);
      // One that is dropped with its amount back takes its key along.
      return entry || backOf(stored) !== null ? [{ stored, entry }] : [];
    }));
    entries = moving.reduce(addToWalletHistory, entries);
    let saveError: string | null = null;
    try {
      entries = await saveMakingRoom(stores.storage, entries, unreadable.own);
      // Only now: until the entry is saved here, the record there is the only trace of it.
      if (records.length > 0) await stores.earlier?.save([...staying, ...unreadable.old]);
    } catch (err) {
      saveError = errorMessage(err);
    }
    return { entries: joined(entries, staying).map((e) => withoutOneTimeKey(e)), checked, unreadable: unreadable.own.length + unreadable.old.length, saveError };
  });
}

/**
 * The entries after a check. Once the first transaction was replaced, two
 * entries hold the same key, and only one of them can settle: its key goes from
 * the other one too. The same when the amount came back.
 */
function withoutSpentKeys(checked: readonly { stored: WalletHistoryEntry; entry: WalletHistoryEntry | null }[]): WalletHistoryEntry[] {
  const keyOf = (e: WalletHistoryEntry) => (e.kind === 'inscribe' ? e.oneTimeKey : undefined);
  const spent = new Set(checked.filter(({ entry }) => entry === null || isSettledEntry(entry)).map(({ stored }) => keyOf(stored)));
  return checked.flatMap(({ entry }) => (entry === null ? [] : [spent.has(keyOf(entry)) ? withoutOneTimeKey(entry) : entry]));
}

/** The transaction that brings the amount of an entry back, by its id. */
const backOf = (e: WalletHistoryEntry): string | null => (e.kind === 'inscribe' ? e.amountBack?.txid ?? null : null);

/** `work` alone on both lists. Always the page's own first: two tabs that take two locks in different orders wait for each other forever. */
function exclusiveOnBoth<T>({ storage, earlier }: WalletHistoryStores, work: () => Promise<T>): Promise<T> {
  return storage.exclusive(() => (earlier ? earlier.exclusive(work) : work()));
}

/** Entries and records as one list, newest first. A transaction in both is shown once, as the entry. */
function joined(entries: readonly WalletHistoryEntry[], records: readonly InscribeHistoryRecord[]): WalletHistoryEntry[] {
  const known = new Set(entries.map(historyEntryTxid));
  return [...entries, ...records.filter((r) => !known.has(r.commit.txid)).map(entryOfRecord)].sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * Save the entries and what could not be read, and return the entries saved.
 * When the storage refuses (a browser's is small and a reveal carries the whole
 * file), entries make room: the ones never sent, then the settled ones,
 * oldest first. Rejects with the storage's error once none is left.
 */
async function saveMakingRoom(storage: WalletHistoryStorage, entries: WalletHistoryEntry[], unreadable: readonly unknown[]): Promise<WalletHistoryEntry[]> {
  for (;;) {
    try {
      await storage.save([...entries, ...unreadable]);
      return entries;
    } catch (err) {
      const dropped = entries.filter((e) => e.status === 'not-sent').pop() ?? entries.filter(isSettledEntry).pop();
      if (!dropped) throw err;
      entries = entries.filter((e) => e !== dropped);
    }
  }
}
