/**
 * @test-kind unit
 * Real:   the store, the check and both formats
 * Faked:  the storage (a JSON text with an optional size limit) and the node
 * Proves: what is stored after recording, refreshing and removing, that a record moves over only once it is
 *         confirmed and saved here, and that nothing still needed is dropped when there is no room
 */
import { pageQueue } from '../inscribe/inscribe-history.js';
import { describe, expect, it } from '@jest/globals';

import type { InscribeHistoryRecord } from '../inscribe/inscribe-history.js';
import type { HistoryNodePorts } from './check-history-entry.js';
import { HISTORY_PARENT_TXID, historyTx } from './history-tx.fixtures.js';
import { settledHistoryEntry, type CatMintHistoryEntry, type InscribeHistoryEntry } from './wallet-history.js';
import { entryOfRecord, loadWalletHistory, recordWalletHistory, refreshWalletHistory, removeFromWalletHistory } from './wallet-history-store.js';

const [COMMIT, REVEAL, MINT, MINT_2] = [historyTx(1), historyTx(2), historyTx(3), historyTx(4)];
const mint: CatMintHistoryEntry = { v: 2, kind: 'cat-mint', createdAt: 5, recipients: [], payer: null, tx: MINT, status: 'pending' };
const mint2: CatMintHistoryEntry = { ...mint, createdAt: 6, tx: MINT_2 };
const record: InscribeHistoryRecord = { v: 1, commit: COMMIT, reveal: REVEAL, inscriptionIds: [`${REVEAL.txid}i0`], createdAt: 4, status: 'pending' };
const exported: InscribeHistoryEntry = { ...entryOfRecord(record), commit: { txid: COMMIT.txid, hex: null }, commitInputs: [`${HISTORY_PARENT_TXID}:1`], status: 'exported' };
const unkeyed: InscribeHistoryEntry = { ...entryOfRecord(record), payer: 'bc1qpayer', status: 'pending' };
const keyed: InscribeHistoryEntry = { ...unkeyed, oneTimeKey: '1f'.repeat(32) };
const FOREIGN = { v: 9, something: 'else' };

/** A storage that holds text, as a browser does, and refuses more than `limit` characters. */
function store(initial: unknown[] | null = null, limit = Infinity) {
  let text = initial === null ? null : JSON.stringify(initial);
  return {
    load: () => (text === null ? null : JSON.parse(text) as unknown),
    save: (list: readonly unknown[]) => {
      const next = JSON.stringify(list);
      if (next.length > limit) throw new Error('quota');
      text = next;
    },
    exclusive: pageQueue(),
    get list() { return text === null ? null : JSON.parse(text) as unknown[]; },
  };
}
const node = (txs: Record<string, 'mempool' | 'confirmed'>, over: Partial<HistoryNodePorts> = {}): HistoryNodePorts => ({
  txStatus: async (txid) => txs[txid] ?? 'missing',
  spenderOf: async () => ({ by: null }),
  txHex: async () => { throw new Error('unknown'); },
  tipHeight: async () => 100,
  blockHeightOf: async () => 95,
  refusalOf: async () => null,
  sendTransaction: async () => 'txid',
  ...over,
});

describe('recordWalletHistory', () => {
  it('adds an entry, replaces the one for the same transaction, and leaves foreign values stored', async () => {
    const s = store([FOREIGN]);
    await recordWalletHistory(s, mint);
    await recordWalletHistory(s, mint2);
    await recordWalletHistory(s, { ...mint, status: 'not-sent' });
    expect(s.list).toEqual([mint2, { ...mint, status: 'not-sent' }, FOREIGN]);
  });

  it('makes room with settled entries, never with one that is still needed', async () => {
    const settled = settledHistoryEntry({ ...mint2, createdAt: 1 });
    const limit = JSON.stringify([mint, exported]).length;
    const roomy = store([exported, settled], limit);
    await recordWalletHistory(roomy, mint);
    expect(roomy.list).toEqual([mint, exported]);

    const waits: CatMintHistoryEntry = { ...mint, status: 'confirmed' };
    const shallow = store([exported, waits], JSON.stringify([exported, waits]).length);
    await expect(recordWalletHistory(shallow, mint2)).rejects.toThrow('quota');
    expect(shallow.list).toEqual([exported, waits]);

    const full = store([mint, exported], limit);
    await expect(recordWalletHistory(full, mint2)).rejects.toThrow('quota');
    expect(full.list).toEqual([mint, exported]);
  });

  it('an entry a page gives back without the one-time key keeps the stored one', async () => {
    const s = store([keyed]);
    const [shown] = (await loadWalletHistory({ storage: s, earlier: null })).entries;
    await recordWalletHistory(s, { ...shown, createdAt: 7 });
    expect(s.list).toEqual([{ ...keyed, createdAt: 7 }]);
  });

  it('an entry that was never sent keeps no one-time key', async () => {
    const s = store([keyed]);
    await recordWalletHistory(s, { ...keyed, status: 'not-sent' });
    expect(s.list).toEqual([{ ...unkeyed, status: 'not-sent' }]);
  });

  it('a storage that loses the one-time key does not keep the entry', async () => {
    let list: unknown[] = [];
    const forgetful = { load: () => list, save: (l: readonly unknown[]) => { list = l.map((e) => ({ ...(e as object), oneTimeKey: undefined })); }, exclusive: pageQueue() };
    await expect(recordWalletHistory(forgetful, keyed)).rejects.toThrow('does not return the entry');
  });

  it('rejects when the storage does not give the entry back', async () => {
    await expect(recordWalletHistory({ load: () => null, save: () => undefined, exclusive: pageQueue() }, mint)).rejects.toThrow('does not return the entry');
  });
});

describe('refreshWalletHistory', () => {
  it('an unconfirmed record stays where it is, with its new status, and is shown beside the entries', async () => {
    const [storage, earlier] = [store([mint]), store([record, FOREIGN])];
    const r = await refreshWalletHistory({ storage, earlier }, node({ [MINT.txid]: 'mempool' }));
    expect([storage.list, earlier.list]).toEqual([[mint], [{ ...record, status: 'commit-missing' }, FOREIGN]]);
    expect(r).toEqual({
      entries: [mint, { ...entryOfRecord(record), status: 'commit-missing' }],
      checked: { [MINT.txid]: { finding: 'waiting' }, [COMMIT.txid]: { finding: 'missing' } },
      unreadable: 1,
      saveError: null,
    });
  });

  it('a confirmed record moves over as a small entry and leaves the other list', async () => {
    const [storage, earlier] = [store(), store([record])];
    const small = settledHistoryEntry(entryOfRecord(record));
    const r = await refreshWalletHistory({ storage, earlier }, node({ [REVEAL.txid]: 'confirmed' }));
    expect([storage.list, earlier.list, r.entries]).toEqual([[small], [], [small]]);
  });

  it('one block deep, then out of the chain: the kept reveal is sent again, from either list', async () => {
    const pending: InscribeHistoryEntry = { ...entryOfRecord(record), status: 'pending' };
    const run = async (stores: { storage: ReturnType<typeof store>; earlier: ReturnType<typeof store> }) => {
      const sent: string[] = [];
      const sendTransaction = async (h: string) => { sent.push(h); return 'txid'; };
      const first = await refreshWalletHistory(stores, node({ [REVEAL.txid]: 'confirmed' }, { blockHeightOf: async () => 100, sendTransaction }));
      const second = await refreshWalletHistory(stores, node({ [COMMIT.txid]: 'mempool' }, { sendTransaction }));
      return { told: [first, second].map((r) => [r.entries[0].status, r.checked[COMMIT.txid].finding]), sent, stored: [stores.storage.list, stores.earlier.list] };
    };
    const told = [['confirmed', 'confirmed'], ['pending', 'waiting']];
    expect(await run({ storage: store([pending]), earlier: store([]) })).toEqual({ told, sent: [REVEAL.hex], stored: [[pending], []] });
    expect(await run({ storage: store([]), earlier: store([record]) })).toEqual({ told, sent: [REVEAL.hex], stored: [[], [{ ...record, status: 'pending' }]] });
  });

  it('the small entry cannot be saved: the record stays where it is, and the failure is told', async () => {
    const [storage, earlier] = [store([mint], JSON.stringify([mint]).length), store([record])];
    storage.save = () => { throw new Error('quota'); };
    const r = await refreshWalletHistory({ storage, earlier }, node({ [REVEAL.txid]: 'confirmed', [MINT.txid]: 'mempool' }));
    expect([storage.list, earlier.list, r.saveError]).toEqual([[mint], [record], 'quota']);
  });

  it.each<[string, number, boolean]>([['five', 96, true], ['six', 95, false]])('the inscription has %s confirmations: whether the one-time key is still stored', async (_, height, isKept) => {
    const storage = store([keyed]);
    const { entries } = await refreshWalletHistory({ storage, earlier: null }, node({ [REVEAL.txid]: 'confirmed' }, { blockHeightOf: async () => height }));
    expect(storage.list).toEqual([isKept ? { ...keyed, status: 'confirmed' } : settledHistoryEntry(unkeyed)]);
    expect(entries).toEqual([isKept ? { ...unkeyed, status: 'confirmed' } : settledHistoryEntry(unkeyed)]);
  });

  it('only the first transaction is deep in the chain: the one-time key stays, since it is needed now', async () => {
    const storage = store([keyed]);
    await refreshWalletHistory({ storage, earlier: null }, node({ [COMMIT.txid]: 'confirmed' }, {
      blockHeightOf: async () => 1, sendTransaction: async () => { throw new Error('min relay fee not met, 0 < 12'); },
    }));
    expect(storage.list).toEqual([{ ...keyed, status: 'commit-only' }]);
  });

  it('the first transaction was replaced: once the pair made for the new one is settled, the key goes from both entries and from no other', async () => {
    const [commit, reveal, otherCommit, otherReveal] = [historyTx(5), historyTx(6), historyTx(7), historyTx(8)];
    const remade: InscribeHistoryEntry = { ...keyed, createdAt: 8, commit, reveal, inscriptionIds: [`${reveal.txid}i0`] };
    const other: InscribeHistoryEntry = { ...remade, createdAt: 9, commit: otherCommit, reveal: otherReveal, inscriptionIds: [`${otherReveal.txid}i0`], oneTimeKey: '2e'.repeat(32) };
    const storage = store([other, remade, keyed]);
    await refreshWalletHistory({ storage, earlier: null }, node({ [reveal.txid]: 'confirmed', [otherReveal.txid]: 'mempool' }, { spenderOf: async () => ({ by: commit.txid, height: 95 }) }));
    const { oneTimeKey: _, ...remadeUnkeyed } = remade;
    expect(storage.list).toEqual([other, settledHistoryEntry(remadeUnkeyed), { ...unkeyed, status: 'commit-missing' }]);
  });

  it('no list a page gets carries the one-time key', async () => {
    const stores = { storage: store([keyed]), earlier: null };
    const lists = [(await loadWalletHistory(stores)).entries, (await refreshWalletHistory(stores, node({ [REVEAL.txid]: 'mempool' }))).entries];
    expect(lists).toEqual([[unkeyed], [unkeyed]]);
    expect(stores.storage.list).toEqual([keyed]);
  });

  it.each<[string, unknown[]]>([
    ['another field is damaged', [{ ...keyed, createdAt: 'yesterday' }]],
    ['a later version wrote it', [{ ...keyed, v: 9 }]],
    ['the key is deeper in it', [{ v: 9, pair: { signed: [{ oneTimeKey: keyed.oneTimeKey }] } }]],
    ['it was cut off', [JSON.stringify([keyed]).slice(0, -3)]],
  ])('a stored value that is no entry stays as it is, and its key is in no answer: %s', async (_, damaged) => {
    const stores = { storage: store([mint, ...damaged]), earlier: store([record, ...damaged]) };
    const answers = [await loadWalletHistory(stores), await refreshWalletHistory(stores, node({ [MINT.txid]: 'mempool', [REVEAL.txid]: 'mempool' }))];
    expect(answers.map((a) => a.unreadable)).toEqual([2, 2]);
    expect(JSON.stringify(answers)).not.toContain(keyed.oneTimeKey);
    expect([stores.storage.list, stores.earlier.list]).toEqual([[mint, ...damaged], [expect.objectContaining({ commit: record.commit }), ...damaged]]);
  });

  it('an obsolete export is dropped; one whose coin is unspent stays', async () => {
    const buried = store([exported]);
    await refreshWalletHistory({ storage: buried, earlier: null }, node({}, { spenderOf: async () => ({ by: MINT.txid, height: 1 }) }));
    const open = store([exported]);
    await refreshWalletHistory({ storage: open, earlier: null }, node({}));
    expect([buried.list, open.list]).toEqual([[], [exported]]);
  });

  it('what another tab writes during the check stays, unless the transaction is in a block', async () => {
    const during = async (status: 'mempool' | 'confirmed') => {
      const s = store([mint]);
      await refreshWalletHistory({ storage: s, earlier: null }, node({}, { txStatus: async () => {
        await recordWalletHistory(s, { ...mint, status: 'not-sent' });
        await recordWalletHistory(s, mint2);
        return status;
      } }));
      return s.list;
    };
    expect(await during('mempool')).toEqual([mint2, { ...mint, status: 'not-sent' }]);
    expect(await during('confirmed')).toEqual([mint2, settledHistoryEntry(mint)]);
  });
});

it('removeFromWalletHistory takes the entry off whichever list holds it, and nothing else', async () => {
  const [storage, earlier] = [store([mint2, mint, FOREIGN]), store([record, FOREIGN])];
  await removeFromWalletHistory({ storage, earlier }, MINT.txid);
  expect([storage.list, earlier.list]).toEqual([[mint2, FOREIGN], [record, FOREIGN]]);
  await removeFromWalletHistory({ storage, earlier }, COMMIT.txid);
  expect([storage.list, earlier.list]).toEqual([[mint2, FOREIGN], [FOREIGN]]);
  expect(await loadWalletHistory({ storage, earlier })).toEqual({ entries: [mint2], unreadable: 2 });
});
