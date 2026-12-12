import { describe, expect, it } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import {
  INSCRIBE_HISTORY_DEFAULT_CAP,
  InscribeHistoryRecord,
  InscribeHistoryStorage,
  PendingRevealResult,
  TxChainStatus,
  addToInscribeHistory,
  decidePendingReveal,
  esploraTxStatus,
  inscribeHistoryRecord,
  readInscribeHistory,
  readInscribeHistoryRecord,
  recordInscribe,
  refreshInscribeHistory,
  resumePendingReveal,
  statusAfter,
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

function memoryStorage(initial: unknown = undefined): InscribeHistoryStorage & { saved: InscribeHistoryRecord[][] } {
  let value = initial;
  const saved: InscribeHistoryRecord[][] = [];
  return {
    saved,
    load: () => value,
    save: (history) => { saved.push(history); value = JSON.parse(JSON.stringify(history)); },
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

  it('readInscribeHistory leaves out entries that are not records and reads a non-list as empty', () => {
    expect(readInscribeHistory([RECORD, { v: 2 }, null])).toEqual([RECORD]);
    expect(readInscribeHistory(undefined)).toEqual([]);
    expect(readInscribeHistory({ 0: RECORD })).toEqual([]);
  });
});

describe('addToInscribeHistory', () => {
  const records = Array.from({ length: 12 }, (_, i) => inscribeHistoryRecord(pair(i + 10), [], i));

  it('keeps the newest ten by default; the oldest drop out', () => {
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
    const confirmed = { ...records[0], status: 'confirmed' as const };
    expect(addToInscribeHistory([records[0], records[1]], confirmed)).toEqual([records[1], confirmed]);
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
  it('recordInscribe adds to what is stored and saves it, capped', async () => {
    const older = inscribeHistoryRecord(pair(2), [], 500);
    const storage = memoryStorage([older]);
    expect(await recordInscribe(storage, RECORD, 1)).toEqual([RECORD]);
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

  it('refresh drops what lies beyond the cap', async () => {
    const storage = memoryStorage([RECORD, { ...inscribeHistoryRecord(pair(4), [], 500), status: 'confirmed' }]);
    const { history } = await refreshInscribeHistory(storage, ports({ [REVEAL_TXID]: 'confirmed' }), 1);
    expect(history).toEqual([{ ...RECORD, status: 'confirmed' }]);
  });
});

describe('esploraTxStatus', () => {
  // Bodies as electrs answers GET /tx/:txid/status, and its 404 for an unknown txid.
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

  it('reads confirmed and mempool from the first endpoint that answers', async () => {
    const confirmed = fetchFrom({ 'https://a': answer(200, '{"confirmed":true,"block_height":1}') });
    expect(await esploraTxStatus(['https://a/'], { fetchImpl: confirmed.fetchImpl })(TXID)).toBe('confirmed');
    expect(confirmed.urls).toEqual([`https://a/tx/${TXID}/status`]);
    const mempool = fetchFrom({ 'https://a': answer(200, '{"confirmed":false}') });
    expect(await esploraTxStatus(['https://a'], { fetchImpl: mempool.fetchImpl })(TXID)).toBe('mempool');
  });

  it('is missing only when every endpoint answers 404', async () => {
    const f = fetchFrom({ 'https://a': answer(404, 'Transaction not found'), 'https://b': answer(404, 'Transaction not found') });
    expect(await esploraTxStatus(['https://a', 'https://b'], { fetchImpl: f.fetchImpl })(TXID)).toBe('missing');
  });

  it('asks the next endpoint after a 404 and takes its answer', async () => {
    const f = fetchFrom({ 'https://a': answer(404, 'Transaction not found'), 'https://b': answer(200, '{"confirmed":false}') });
    expect(await esploraTxStatus(['https://a', 'https://b'], { fetchImpl: f.fetchImpl })(TXID)).toBe('mempool');
  });

  it.each([
    ['an unreachable endpoint next to a 404', { 'https://a': answer(404, 'Transaction not found'), 'https://b': new Error('ECONNREFUSED') }, 'https://b: ECONNREFUSED'],
    ['a 200 without a status', { 'https://a': answer(200, '<html>'), 'https://b': answer(404, 'Transaction not found') }, 'https://a: HTTP 200 <html>'],
    ['a 502', { 'https://a': answer(502, 'Bad Gateway'), 'https://b': answer(404, 'Transaction not found') }, 'https://a: HTTP 502 Bad Gateway'],
  ])('rejects instead of answering missing on %s', async (_label, byBase, named) => {
    const f = fetchFrom(byBase);
    await expect(esploraTxStatus(['https://a', 'https://b'], { fetchImpl: f.fetchImpl })(TXID)).rejects.toThrow(named);
  });

  it('refuses to exist without an endpoint', () => {
    expect(() => esploraTxStatus([])).toThrow('esploraTxStatus needs at least one endpoint');
  });
});
