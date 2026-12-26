import { describe, expect, it } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import {
  INSCRIBE_HISTORY_DEFAULT_CAP,
  InscribeHistoryRecord,
  InscribeHistoryStatus,
  InscribeHistoryStorage,
  PendingRevealResult,
  TxChainStatus,
  addToInscribeHistory,
  browserInscribeHistory,
  decidePendingReveal,
  esploraTxStatus,
  inscribeHistoryRecord,
  readInscribeHistory,
  readInscribeHistoryRecord,
  recordInscribe,
  inscribeStatusSentence,
  refreshInscribeHistory,
  resumePendingReveal,
  statusAfter,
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

function memoryStorage(initial: unknown = undefined): InscribeHistoryStorage & { saved: unknown[] } {
  let value = initial;
  const saved: unknown[] = [];
  return {
    saved,
    load: () => value,
    save: (history) => { saved.push(history); value = JSON.parse(JSON.stringify(history)); },
    exclusive: pageQueue(),
  };
}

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

describe('addToInscribeHistory', () => {
  const records = Array.from({ length: 12 }, (_, i): InscribeHistoryRecord => ({ ...inscribeHistoryRecord(pair(i + 10), [], i), status: 'confirmed' }));

  it.each(['pending', 'commit-only', 'commit-missing'] as const)('a %s record never drops out, however many come after it, and takes no place of a confirmed one', (status) => {
    const open = { ...inscribeHistoryRecord(pair(9), [], -1), status };
    let history: InscribeHistoryRecord[] = [open];
    for (const r of records) history = addToInscribeHistory(history, r, 3);
    expect(history.map(r => r.createdAt)).toEqual([11, 10, 9, -1]);
  });

  it('a pair the node refused counts as settled', () => {
    const refused = { ...inscribeHistoryRecord(pair(9), [], -1), status: 'not-sent' as const };
    expect(addToInscribeHistory([refused], records[0], 1)).toEqual([records[0]]);
  });

  it('keeps the newest ten confirmed ones by default; the oldest drop out', () => {
    let history: InscribeHistoryRecord[] = [];
    for (const r of records) history = addToInscribeHistory(history, r);
    expect(INSCRIBE_HISTORY_DEFAULT_CAP).toBe(10);
    expect(history.map(r => r.createdAt)).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  });

  it('takes another cap', () => {
    let history: InscribeHistoryRecord[] = [];
    for (const r of records) history = addToInscribeHistory(history, r, 3);
    expect(history.map(r => r.createdAt)).toEqual([11, 10, 9]);
  });

  it('replaces a record with the same commit instead of adding a second', () => {
    const again = { ...records[0], status: 'pending' as const };
    expect(addToInscribeHistory([records[0], records[1]], again)).toEqual([records[1], again]);
  });

  it('orders by createdAt, newest first, whatever order the records came in', () => {
    expect(addToInscribeHistory([records[5], records[2]], records[3]).map(r => r.createdAt)).toEqual([5, 3, 2]);
  });
});

describe('decidePendingReveal', () => {
  it.each<[TxChainStatus, TxChainStatus, string]>([
    ['confirmed', 'confirmed', 'done'],
    ['missing', 'confirmed', 'done'],
    ['confirmed', 'mempool', 'wait'],
    ['mempool', 'mempool', 'wait'],
    ['mempool', 'missing', 'resend'],
    ['confirmed', 'missing', 'resend'],
    ['missing', 'missing', 'check-wallet'],
  ])('commit %s, reveal %s -> %s', (commit, reveal, action) => {
    expect(decidePendingReveal({ commit, reveal }).action).toBe(action);
  });
});

function ports(statuses: Record<string, TxChainStatus | Error>, send: () => Promise<string> = async () => REVEAL_TXID) {
  const log: string[] = [];
  return {
    log,
    txStatus: async (txid: string) => {
      log.push(`status ${txid === COMMIT_TXID ? 'commit' : txid === REVEAL_TXID ? 'reveal' : txid.slice(0, 8)}`);
      const s = statuses[txid];
      if (s instanceof Error) throw s;
      return s;
    },
    sendTransaction: async (h: string) => { log.push(`send ${h === PAIR.reveal.hex ? 'reveal' : 'other'}`); return send(); },
  };
}

describe('resumePendingReveal', () => {
  it('sends the kept reveal when the commit is out and the reveal is not', async () => {
    const p = ports({ [COMMIT_TXID]: 'confirmed', [REVEAL_TXID]: 'missing' });
    expect(await resumePendingReveal(RECORD, p)).toEqual({ decision: { action: 'resend', why: 'commit-without-reveal' }, resend: 'sent' });
    expect(p.log).toEqual(['status reveal', 'status commit', 'send reveal']);
  });

  it('asks only for the reveal when it is already confirmed', async () => {
    const p = ports({ [REVEAL_TXID]: 'confirmed' });
    expect(await resumePendingReveal(RECORD, p)).toEqual({ decision: { action: 'done', why: 'reveal-confirmed' } });
    expect(p.log).toEqual(['status reveal']);
  });

  it('counts a node that already holds the reveal as sent', async () => {
    const p = ports({ [COMMIT_TXID]: 'mempool', [REVEAL_TXID]: 'missing' }, async () => { throw new Error('sendrawtransaction RPC error: {"code":-27,"message":"txn-already-in-mempool"}'); });
    expect((await resumePendingReveal(RECORD, p)).resend).toBe('sent');
  });

  it('reports a refused resend with the node reason', async () => {
    const p = ports({ [COMMIT_TXID]: 'mempool', [REVEAL_TXID]: 'missing' }, async () => { throw new Error('min relay fee not met'); });
    expect(await resumePendingReveal(RECORD, p)).toEqual({
      decision: { action: 'resend', why: 'commit-without-reveal' }, resend: 'failed', reason: 'min relay fee not met',
    });
  });

  it.each([
    ['reveal', { [REVEAL_TXID]: new Error('HTTP 502') }],
    ['commit', { [REVEAL_TXID]: 'missing' as const, [COMMIT_TXID]: new Error('HTTP 502') }],
  ])('a %s status that cannot be read waits and sends nothing', async (_which, statuses) => {
    const p = ports(statuses);
    expect(await resumePendingReveal(RECORD, p)).toEqual({ decision: { action: 'wait', why: 'status-unavailable' }, reason: 'HTTP 502' });
    expect(p.log.some(l => l.startsWith('send'))).toBe(false);
  });

  it('sends nothing when neither transaction is on the network', async () => {
    const p = ports({ [COMMIT_TXID]: 'missing', [REVEAL_TXID]: 'missing' });
    expect(await resumePendingReveal(RECORD, p)).toEqual({ decision: { action: 'check-wallet', why: 'commit-missing' } });
    expect(p.log).toEqual(['status reveal', 'status commit']);
  });
});

describe('statusAfter', () => {
  const resend = { action: 'resend', why: 'commit-without-reveal' } as const;
  it.each<[PendingRevealResult, string]>([
    [{ decision: { action: 'done', why: 'reveal-confirmed' } }, 'confirmed'],
    [{ decision: { action: 'check-wallet', why: 'commit-missing' } }, 'commit-missing'],
    [{ decision: resend, resend: 'sent' }, 'pending'],
    [{ decision: resend, resend: 'failed' }, 'commit-only'],
    [{ decision: { action: 'wait', why: 'reveal-in-mempool' } }, 'pending'],
    [{ decision: { action: 'wait', why: 'status-unavailable' } }, 'commit-only'],
  ])('%j -> %s (last known: commit-only)', (result, status) => {
    expect(statusAfter('commit-only', result)).toBe(status);
  });
});

describe('recordInscribe / refreshInscribeHistory over a storage port', () => {
  it('recordInscribe adds to what is stored and saves it, the confirmed ones capped', async () => {
    const older = { ...inscribeHistoryRecord(pair(2), [], 500), status: 'confirmed' as const };
    const storage = memoryStorage([older]);
    expect(await recordInscribe(storage, RECORD, 0)).toEqual([RECORD]);
    expect(storage.saved).toEqual([[RECORD]]);
  });

  it('refresh resends a missing reveal, keeps confirmed records without asking, and saves the new statuses', async () => {
    const confirmed = { ...inscribeHistoryRecord(pair(3), [], 500), status: 'confirmed' as const };
    const storage = memoryStorage([RECORD, confirmed]);
    const p = ports({ [COMMIT_TXID]: 'confirmed', [REVEAL_TXID]: 'missing' });
    const { history, results } = await refreshInscribeHistory(storage, p);
    expect(history).toEqual([{ ...RECORD, status: 'pending' }, confirmed]);
    expect(results).toEqual({ [COMMIT_TXID]: { decision: { action: 'resend', why: 'commit-without-reveal' }, resend: 'sent' } });
    expect(storage.saved).toEqual([history]);
    expect(p.log).toEqual(['status reveal', 'status commit', 'send reveal']);
  });

  it('a reveal below the mempool minimum stays commit-only and is resent on every refresh until it gets in', async () => {
    const storage = memoryStorage([RECORD]);
    const statuses = { [COMMIT_TXID]: 'confirmed' as const, [REVEAL_TXID]: 'missing' as const };
    const refused = ports(statuses, async () => { throw new Error('mempool min fee not met, 300 < 1200'); });
    expect((await refreshInscribeHistory(storage, refused)).history).toEqual([{ ...RECORD, status: 'commit-only' }]);
    expect((await refreshInscribeHistory(storage, refused)).history).toEqual([{ ...RECORD, status: 'commit-only' }]);
    expect(refused.log.filter(l => l === 'send reveal')).toHaveLength(2);

    // The minimum fell: the same pre-signed reveal gets in.
    const accepted = ports(statuses);
    expect((await refreshInscribeHistory(storage, accepted)).history).toEqual([{ ...RECORD, status: 'pending' }]);
    expect(accepted.log).toContain('send reveal');
  });

  it('refresh marks a confirmed reveal and keeps the record', async () => {
    const storage = memoryStorage([RECORD]);
    const { history } = await refreshInscribeHistory(storage, ports({ [REVEAL_TXID]: 'confirmed' }));
    expect(history).toEqual([{ ...RECORD, status: 'confirmed' }]);
  });

  it('refresh keeps the last known status when a status cannot be read', async () => {
    const commitOnly = { ...RECORD, status: 'commit-only' as const };
    const storage = memoryStorage([commitOnly]);
    const { history } = await refreshInscribeHistory(storage, ports({ [REVEAL_TXID]: new Error('HTTP 502') }));
    expect(history).toEqual([commitOnly]);
  });

  it('refresh drops confirmed records beyond the cap and checks every open one', async () => {
    const older = inscribeHistoryRecord(pair(5), [], 100);
    const storage = memoryStorage([{ ...inscribeHistoryRecord(pair(4), [], 500), status: 'confirmed' }, older]);
    const { history } = await refreshInscribeHistory(storage, ports({ [older.reveal.txid]: 'confirmed' }), 0);
    expect(history).toEqual([{ ...older, status: 'confirmed' }]);
  });

  it('refresh keeps what another tab stored while the statuses were read', async () => {
    const storage = memoryStorage([RECORD]);
    const added = inscribeHistoryRecord(pair(6), [], 2_000);
    const p = ports({ [REVEAL_TXID]: 'confirmed' });
    const { history } = await refreshInscribeHistory(storage, { ...p, txStatus: async (txid) => { await recordInscribe(storage, added); return p.txStatus(txid); } });
    expect(history).toEqual([added, { ...RECORD, status: 'confirmed' }]);
    expect(storage.load()).toEqual(history);
  });

  it.each([
    ['confirmed by another tab', { ...RECORD, status: 'confirmed' as const }],
    ['sent again by another tab', { ...RECORD, createdAt: 3_000 }],
    ['found refused by another tab', { ...RECORD, status: 'not-sent' as const }],
  ])('refresh keeps a record that was %s in between', async (_what, newer) => {
    const storage = memoryStorage([RECORD]);
    const { history } = await refreshInscribeHistory(storage, {
      ...ports({}), txStatus: async () => { await recordInscribe(storage, newer); return 'missing'; },
    });
    expect(history).toEqual([newer]);
  });

  it.each([
    ['keeps nothing', () => undefined],
    ['cuts the reveal', () => [{ ...RECORD, reveal: { ...RECORD.reveal, hex: RECORD.reveal.hex.slice(2) } }]],
    ['cuts the commit', () => [{ ...RECORD, commit: { ...RECORD.commit, hex: '' } }]],
    ['holds other values', () => [null, {}]],
  ])('recordInscribe rejects when the storage takes the record but %s', async (_what, load) => {
    await expect(recordInscribe({ load, save: () => undefined, exclusive: pageQueue() }, RECORD)).rejects.toThrow('the storage does not return the record it was given');
  });

  it.each([['a list with other entries', [{ v: 2, reveal: 'kept as it is' }, null]], ['a value that is no list', '[{"v":1,"com']])('an entry that cannot be read is stored again and named: %s', async (_what, before) => {
    const unreadable = Array.isArray(before) ? before : [before];
    const storage = memoryStorage(before);
    expect(await recordInscribe(storage, RECORD)).toEqual([RECORD]);
    expect(storage.load()).toEqual([RECORD, ...unreadable]);
    const refreshed = await refreshInscribeHistory(storage, ports({ [REVEAL_TXID]: 'confirmed' }), 0);
    expect(refreshed.unreadable).toEqual(unreadable);
    expect(storage.load()).toEqual([{ ...RECORD, status: 'confirmed' }, ...unreadable]);
  });

  it.each<[string, Record<string, TxChainStatus | Error>, InscribeHistoryStatus]>([
    ['is on the network after all', { [COMMIT_TXID]: 'mempool', [REVEAL_TXID]: 'mempool' }, 'pending'],
    ['has its commit out', { [COMMIT_TXID]: 'confirmed', [REVEAL_TXID]: 'missing' }, 'pending'],
    ['is still nowhere', { [COMMIT_TXID]: 'missing', [REVEAL_TXID]: 'missing' }, 'not-sent'],
    ['cannot be looked up', { [REVEAL_TXID]: new Error('HTTP 502') }, 'not-sent'],
  ])('a pair the node refused that %s', async (_what, statuses, status) => {
    const { history } = await refreshInscribeHistory(memoryStorage([{ ...RECORD, status: 'not-sent' }]), ports(statuses));
    expect(history).toEqual([{ ...RECORD, status }]);
  });

  it('refresh reports what it found and resent also when it cannot be saved', async () => {
    const storage = { ...memoryStorage([RECORD]), save: () => { throw new Error('QuotaExceededError'); } };
    const p = ports({ [COMMIT_TXID]: 'confirmed', [REVEAL_TXID]: 'missing' });
    expect(await refreshInscribeHistory(storage, p)).toEqual({
      history: [RECORD],
      results: { [COMMIT_TXID]: { decision: { action: 'resend', why: 'commit-without-reveal' }, resend: 'sent' } },
      unreadable: [],
      saveError: 'QuotaExceededError',
    });
    expect((await refreshInscribeHistory(memoryStorage([RECORD]), p)).saveError).toBeNull();
  });

  it('a reveal seen in a block is confirmed, also when the record was written in between', async () => {
    const storage = memoryStorage([RECORD]);
    const { history } = await refreshInscribeHistory(storage, {
      ...ports({}), txStatus: async () => { await recordInscribe(storage, { ...RECORD, createdAt: 3_000 }); return 'confirmed'; },
    });
    expect(history).toEqual([{ ...RECORD, createdAt: 3_000, status: 'confirmed' }]);
  });

  describe('browserInscribeHistory', () => {
    const browser = (initial: Record<string, string> = {}) => {
      const values = new Map(Object.entries(initial));
      return { values, getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); } };
    };

    it.each(['cube_signed_reveals_mainnet', 'ordpool-signed-reveals-mainnet'])('reads a list of v1 records stored as JSON under %s and resends from it', async (key) => {
      const local = browser({ [key]: JSON.stringify([RECORD]), other: 'untouched' });
      const p = ports({ [COMMIT_TXID]: 'confirmed', [REVEAL_TXID]: 'missing' });
      const { results } = await refreshInscribeHistory(browserInscribeHistory(() => local, key), p);
      expect(results[COMMIT_TXID].resend).toBe('sent');
      expect(p.log).toContain('send reveal');
      expect([...local.values]).toEqual([[key, JSON.stringify([RECORD])], ['other', 'untouched']]);
    });

    it('starts empty, and keeps text that is no JSON as it is', async () => {
      const [empty, cut] = [browser(), browser({ k: '[{"v":1,"commit":{"tx' })];
      await recordInscribe(browserInscribeHistory(() => empty, 'k'), RECORD);
      await recordInscribe(browserInscribeHistory(() => cut, 'k'), RECORD);
      expect(JSON.parse(empty.values.get('k')!)).toEqual([RECORD]);
      expect(JSON.parse(cut.values.get('k')!)).toEqual([RECORD, '[{"v":1,"commit":{"tx']);
    });

    it('a browser that blocks site data rejects', async () => {
      const blocked = browserInscribeHistory(() => { throw new Error('SecurityError'); }, 'k');
      await expect(recordInscribe(blocked, RECORD)).rejects.toThrow('SecurityError');
    });
  });

  describe('a storage that is full', () => {
    const settled = [300, 200].map((at, i) => ({ ...inscribeHistoryRecord(pair(7 + i), [], at), status: 'confirmed' as const }));
    const holding = (initial: InscribeHistoryRecord[], max: number) => {
      const storage = memoryStorage(initial);
      const save = storage.save.bind(storage);
      return { ...storage, save: (h: readonly unknown[]) => { if (h.length > max) throw new Error('QuotaExceededError'); return save(h); } };
    };

    it('settled records make room: what was not sent first, then the confirmed ones, oldest first', async () => {
      const refused = { ...inscribeHistoryRecord(pair(10), [], 900), status: 'not-sent' as const };
      const after = async (max: number) => {
        const storage = holding([...settled, refused], max);
        const returned = await recordInscribe(storage, RECORD);
        expect(storage.load()).toEqual(returned);
        return returned;
      };
      expect(await after(3)).toEqual([RECORD, ...settled]);
      expect(await after(2)).toEqual([RECORD, settled[0]]);
      expect(await after(1)).toEqual([RECORD]);
    });

    it.each(['pending', 'commit-only', 'commit-missing'] as const)('a %s record does not: the storage error comes out and what is stored stays', async (status) => {
      const open = { ...inscribeHistoryRecord(pair(9), [], 100), status };
      const storage = holding([settled[0], open], 1);
      await expect(recordInscribe(storage, RECORD)).rejects.toThrow('QuotaExceededError');
      expect(storage.load()).toEqual([settled[0], open]);
    });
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

describe('inscribeStatusSentence', () => {
  it.each([
    ['pending', 'Your inscription was sent. Waiting for it to be confirmed in a block.'],
    ['commit-only', 'The first transaction is out, the second is not yet. Sending it again.'],
    ['commit-missing', 'The network does not know these transactions. Check your wallet before you try again.'],
    ['confirmed', 'Your inscription is confirmed.'],
    ['not-sent', 'The network did not accept these transactions, so nothing was sent.'],
  ] as const)('%s', (status, sentence) => {
    expect(inscribeStatusSentence({ status }, undefined)).toBe(sentence);
  });

  it('a check without an answer says so, and one with an answer does not', () => {
    const unanswered = { decision: { action: 'wait', why: 'status-unavailable' }, reason: 'fetch failed' } as const;
    const inMempool = { decision: { action: 'wait', why: 'reveal-in-mempool' } } as const;
    expect([unanswered, inMempool].map((result) => inscribeStatusSentence({ status: 'pending' }, result))).toEqual([
      'We could not check your inscription just now. We will ask again.',
      'Your inscription was sent. Waiting for it to be confirmed in a block.',
    ]);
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
