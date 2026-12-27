import { describe, expect, it } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import type { HistoryNodePorts } from '../history/check-history-entry.js';
import type { WalletHistoryEntry } from '../history/wallet-history.js';
import { entryOfRecord, recordWalletHistory, refreshWalletHistory } from '../history/wallet-history-store.js';
import {
  InscribeHistoryRecord,
  browserInscribeHistory,
  esploraTxStatus,
  inscribeHistoryRecord,
  readInscribeHistory,
  readInscribeHistoryRecord,
  unreadableInscribeEntries, pageQueue
} from './inscribe-history.js';

// Plain NODE unit test (esploraTxStatus needs fetch's Response). Commit and
// reveal are real finalized transactions (a placeholder witness stands in for
// the signatures), the reveal spending the commit's output 0, so every txid is
// computed the way the node computes it.

const RECIPIENT = btc.p2tr(hex.decode('5df12ac222a1cd78dd4681c7c7a56f3e273884a086b2b6100957d20c73be3c37'), undefined, btc.NETWORK).script;

function finalTx(inputTxid: string, amount: bigint): btc.Transaction {
  const tx = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
  tx.addInput({ txid: inputTxid, index: 0 });
  tx.addOutput({ script: RECIPIENT, amount });
  tx.updateInput(0, { finalScriptWitness: [new Uint8Array(64).fill(7)] }, true);
  return tx;
}

/** A commit/reveal pair; `seed` makes each pair's txids distinct. */
function pair(seed: number) {
  const commit = finalTx(seed.toString(16).padStart(64, '0'), 10_000n);
  const reveal = finalTx(commit.id, 546n);
  return { commit: { txid: commit.id, hex: commit.hex }, reveal: { txid: reveal.id, hex: reveal.hex } };
}

const PAIR = pair(1);
const COMMIT_TXID = PAIR.commit.txid;
const REVEAL_TXID = PAIR.reveal.txid;
const RECORD: InscribeHistoryRecord = inscribeHistoryRecord(PAIR, [`${REVEAL_TXID}i0`], 1_000);

describe('inscribeHistoryRecord / readInscribeHistoryRecord', () => {
  it('keeps the pair, the inscription ids, the time and starts pending, with no key', () => {
    expect(RECORD).toEqual({
      v: 1,
      commit: PAIR.commit,
      reveal: PAIR.reveal,
      inscriptionIds: [`${REVEAL_TXID}i0`],
      createdAt: 1_000,
      status: 'pending',
    });
  });

  it('reads back a stored record through JSON', () => {
    expect(readInscribeHistoryRecord(JSON.parse(JSON.stringify(RECORD)))).toEqual(RECORD);
  });

  it.each([
    ['null', null],
    ['a string', 'x'],
    ['another version', { ...RECORD, v: 2 }],
    ['a commit txid that is not 64 hex', { ...RECORD, commit: { ...RECORD.commit, txid: 'abc' } }],
    ['a reveal txid in upper case', { ...RECORD, reveal: { ...RECORD.reveal, txid: RECORD.reveal.txid.toUpperCase() } }],
    ['a reveal hex that is not a string', { ...RECORD, reveal: { ...RECORD.reveal, hex: 7 } }],
    ['a reveal hex that is not a transaction', { ...RECORD, reveal: { ...RECORD.reveal, hex: 'zz' } }],
    ['a commit hex of another transaction', { ...RECORD, commit: { ...RECORD.commit, hex: RECORD.reveal.hex } }],
    ['a reveal hex of another transaction', { ...RECORD, reveal: { ...RECORD.reveal, hex: RECORD.commit.hex } }],
    ['an inscription id without the index', { ...RECORD, inscriptionIds: [REVEAL_TXID] }],
    ['inscription ids that are not a list', { ...RECORD, inscriptionIds: `${REVEAL_TXID}i0` }],
    ['a createdAt that is not a number', { ...RECORD, createdAt: '1000' }],
    ['a createdAt that is not finite', { ...RECORD, createdAt: Infinity }],
    ['an unknown status', { ...RECORD, status: 'lost' }],
  ])('refuses %s', (_label, value) => {
    expect(readInscribeHistoryRecord(value)).toBeNull();
  });

  it('names the stored entries that are not records, a value that is no list as one', () => {
    expect(unreadableInscribeEntries([RECORD, { v: 2 }, null])).toEqual([{ v: 2 }, null]);
    expect(unreadableInscribeEntries('cut off')).toEqual(['cut off']);
    expect([unreadableInscribeEntries(undefined), unreadableInscribeEntries(null), unreadableInscribeEntries([RECORD])]).toEqual([[], [], []]);
  });

  it('readInscribeHistory leaves out entries that are not records and reads a non-list as empty', () => {
    expect(readInscribeHistory([RECORD, { v: 2 }, null])).toEqual([RECORD]);
    expect(readInscribeHistory(undefined)).toEqual([]);
    expect(readInscribeHistory({ 0: RECORD })).toEqual([]);
  });
});

describe('browserInscribeHistory', () => {
  const browser = (initial: Record<string, string> = {}) => {
    const values = new Map(Object.entries(initial));
    return { values, getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); } };
  };
  /** A node that has the commit and not the reveal. */
  const commitOnly = () => {
    const sent: string[] = [];
    const node: HistoryNodePorts = {
      txStatus: async (txid) => (txid === COMMIT_TXID ? 'confirmed' : 'missing'),
      spenderOf: async () => ({ by: null }),
      txHex: async () => { throw new Error('unknown'); },
      tipHeight: async () => 100,
      blockHeightOf: async () => 95,
      refusalOf: async () => null,
      sendTransaction: async (h) => { sent.push(h); return REVEAL_TXID; },
    };
    return { node, sent };
  };
  const ENTRY: WalletHistoryEntry = { ...entryOfRecord(RECORD), commitInputs: [`${'0'.repeat(63)}1:0`] };

  it.each(['cube_signed_reveals_mainnet', 'ordpool-signed-reveals-mainnet'])('reads a list of v1 records stored as JSON under %s and resends from it', async (key) => {
    const text = `[{"v":1,"commit":{"txid":"${COMMIT_TXID}","hex":"${PAIR.commit.hex}"},"reveal":{"txid":"${REVEAL_TXID}","hex":"${PAIR.reveal.hex}"},"inscriptionIds":["${REVEAL_TXID}i0"],"createdAt":1000,"status":"pending"}]`;
    const local = browser({ [key]: text, other: 'untouched' });
    const { node, sent } = commitOnly();
    const stores = { storage: browserInscribeHistory(() => local, 'own'), earlier: browserInscribeHistory(() => local, key) };
    const { entries, saveError } = await refreshWalletHistory(stores, node);
    expect([entries, saveError, sent]).toEqual([[entryOfRecord(RECORD)], null, [PAIR.reveal.hex]]);
    expect(Object.fromEntries(local.values)).toEqual({ [key]: text, other: 'untouched', own: '[]' });
  });

  it('starts empty, and keeps text that is no JSON as it is', async () => {
    const [empty, cut] = [browser(), browser({ k: '[{"v":1,"commit":{"tx' })];
    await recordWalletHistory(browserInscribeHistory(() => empty, 'k'), ENTRY);
    await recordWalletHistory(browserInscribeHistory(() => cut, 'k'), ENTRY);
    expect(JSON.parse(empty.values.get('k')!)).toEqual([ENTRY]); // why: recordWalletHistory rejects unless it stored something
    expect(JSON.parse(cut.values.get('k')!)).toEqual([ENTRY, '[{"v":1,"commit":{"tx']); // why: as above
  });

  it('a browser that blocks site data rejects', async () => {
    const blocked = browserInscribeHistory(() => { throw new Error('SecurityError'); }, 'k');
    await expect(recordWalletHistory(blocked, ENTRY)).rejects.toThrow('SecurityError');
  });
});

describe('esploraTxStatus', () => {
  // As api.ordpool.space answers GET /tx/:txid (captured 2026-12-22, the
  // confirmed one shortened to its first and status fields), and what it
  // answers on /tx/:txid/status for a txid it does not know, with HTTP 200.
  const CONFIRMED = '{"fee":0,"locktime":0,"status":{"block_hash":"000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f","block_height":0,"block_time":1231006505,"confirmed":true},"txid":"4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b"}';
  const IN_MEMPOOL = `{"fee":0,"locktime":0,"status":{"confirmed":false},"txid":"${REVEAL_TXID}"}`;
  const STATUS_OF_UNKNOWN = '{"confirmed":false}';
  const answer = (status: number, body: string) => new Response(body, { status });
  const fetchFrom = (byBase: Record<string, Response | Error>) => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      const base = Object.keys(byBase).find(b => url.startsWith(b))!; // why: every test lists each base it passes
      const r = byBase[base];
      if (r instanceof Error) throw r;
      return r;
    }) as unknown as typeof fetch;
    return { urls, fetchImpl };
  };
  const TXID = REVEAL_TXID;
  const GENESIS_TX = '4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b';

  it('reads confirmed and mempool from the first endpoint that answers', async () => {
    const confirmed = fetchFrom({ 'https://a': answer(200, CONFIRMED) });
    expect(await esploraTxStatus(['https://a/'], { fetchImpl: confirmed.fetchImpl })(GENESIS_TX)).toBe('confirmed');
    expect(confirmed.urls).toEqual([`https://a/tx/${GENESIS_TX}`]);
    const mempool = fetchFrom({ 'https://a': answer(200, IN_MEMPOOL) });
    expect(await esploraTxStatus(['https://a'], { fetchImpl: mempool.fetchImpl })(TXID)).toBe('mempool');
  });

  it('is missing only when every endpoint answers 404', async () => {
    const f = fetchFrom({ 'https://a': answer(404, 'Transaction not found'), 'https://b': answer(404, 'Transaction not found') });
    expect(await esploraTxStatus(['https://a', 'https://b'], { fetchImpl: f.fetchImpl })(TXID)).toBe('missing');
  });

  it('asks the next endpoint after a 404 and takes its answer', async () => {
    const f = fetchFrom({ 'https://a': answer(404, 'Transaction not found'), 'https://b': answer(200, IN_MEMPOOL) });
    expect(await esploraTxStatus(['https://a', 'https://b'], { fetchImpl: f.fetchImpl })(TXID)).toBe('mempool');
  });

  it.each([
    ['an unreachable endpoint next to a 404', { 'https://a': answer(404, 'Transaction not found'), 'https://b': new Error('ECONNREFUSED') }, 'https://b: ECONNREFUSED'],
    ['a 200 without a status', { 'https://a': answer(200, '<html>'), 'https://b': answer(404, 'Transaction not found') }, 'https://a: HTTP 200 <html>'],
    ['what /status says about an unknown transaction', { 'https://a': answer(200, STATUS_OF_UNKNOWN), 'https://b': answer(404, 'Transaction not found') }, 'https://a: HTTP 200 {"confirmed":false}'],
    ['the answer about another transaction', { 'https://a': answer(200, CONFIRMED), 'https://b': answer(404, 'Transaction not found') }, 'https://a: HTTP 200 {"fee":0'],
    ['a 502', { 'https://a': answer(502, 'Bad Gateway'), 'https://b': answer(404, 'Transaction not found') }, 'https://a: HTTP 502 Bad Gateway'],
  ])('rejects instead of answering missing on %s', async (_label, byBase, named) => {
    const f = fetchFrom(byBase);
    await expect(esploraTxStatus(['https://a', 'https://b'], { fetchImpl: f.fetchImpl })(TXID)).rejects.toThrow(named);
  });

  it.each([
    ['no hex', 'not-a-txid'],
    ['nothing', ''],
    ['one character short', TXID.slice(1)],
    ['an outpoint', `${TXID}:0`],
    ['a line break after', `${TXID}\n`],
  ])('rejects a text that is no txid before asking any server: %s', async (_case, text) => {
    const f = fetchFrom({ 'https://a': answer(404, '') });
    await expect(esploraTxStatus(['https://a'], { fetchImpl: f.fetchImpl })(text)).rejects.toThrow('is not a txid');
    expect(f.urls).toEqual([]);
  });

  it('refuses to exist without an endpoint', () => {
    expect(() => esploraTxStatus([])).toThrow('esploraTxStatus needs at least one endpoint');
  });
});

describe('exclusive: one piece of work on a stored list after the other', () => {
  /** Two pieces of work through two storages of the same key: the order they ran in. */
  const order = async (key: string) => {
    const open = () => ({ getItem: () => null, setItem: () => undefined });
    const log: string[] = [];
    const work = (name: string) => browserInscribeHistory(open, key).exclusive(async () => {
      log.push(`${name} in`);
      await new Promise((resolve) => setImmediate(resolve));
      log.push(`${name} out`);
      if (name === 'a') throw new Error('a failed');
      return name;
    });
    const settled = await Promise.allSettled([work('a'), work('b')]);
    return { log, settled };
  };
  const APART = { log: ['a in', 'a out', 'b in', 'b out'], settled: [{ status: 'rejected', reason: new Error('a failed') }, { status: 'fulfilled', value: 'b' }] };

  it('without Web Locks the page keeps its own work apart, and a failure lets the next one in', async () => {
    const navigator = jest.replaceProperty(globalThis, 'navigator', {} as Navigator);
    try { expect(await order('no-locks')).toEqual(APART); } finally { navigator.restore(); }
  });

  it('with Web Locks it asks for the lock named after the key', async () => {
    const asked: string[] = [];
    const queue = pageQueue();
    const locks = { request: (name: string, work: () => Promise<unknown>) => { asked.push(name); return queue(work); } };
    const navigator = jest.replaceProperty(globalThis, 'navigator', { locks } as unknown as Navigator);
    try { expect(await order('mine')).toEqual(APART); } finally { navigator.restore(); }
    expect(asked).toEqual(['wallet-history:mine', 'wallet-history:mine']);
  });
});
