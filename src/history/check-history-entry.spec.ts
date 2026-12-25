/**
 * @test-kind unit
 * Real:   checkHistoryEntry and the history format, transactions built here
 * Faked:  the node (HistoryNodePorts), answering per transaction and coin
 * Proves: what every combination of node answers makes of a cat mint, an inscribe and an exported pair, what is
 *         sent, and that an unreadable answer changes nothing stored
 */
import { describe, expect, it } from '@jest/globals';

import { HISTORY_PARENT_TXID, historyTx } from './history-tx.fixtures.js';
import { checkHistoryEntry, coinsOf, type CoinSpender, type HistoryNodePorts } from './check-history-entry.js';
import { CORE_REFUSALS } from './core-refusal.js';
import { settledHistoryEntry, type CatMintHistoryEntry, type InscribeHistoryEntry } from './wallet-history.js';

const PARENT = HISTORY_PARENT_TXID;
const [COMMIT, REVEAL, MINT] = [historyTx(1), historyTx(2), historyTx(3, 4)];
const OTHER = 'ef'.repeat(32);
const base = { v: 2 as const, createdAt: 5, recipients: [], payer: null };
const mint: CatMintHistoryEntry = { ...base, kind: 'cat-mint', tx: MINT, status: 'pending' };
const inscribe: InscribeHistoryEntry = { ...base, kind: 'inscribe', commit: COMMIT, reveal: REVEAL, inscriptionIds: [`${REVEAL.txid}i0`], commitInputs: [`${PARENT}:1`], status: 'pending' };
const exported: InscribeHistoryEntry = { ...inscribe, status: 'exported', commit: { txid: COMMIT.txid, hex: null } };

/** A node that knows `txs`, sees `spent` coins, and is unreadable for whatever is `'down'`. Its tip is block 100. */
function node(txs: Record<string, 'mempool' | 'confirmed' | 'down'> = {}, spent: Record<string, CoinSpender | 'down'> = {}, over: Partial<HistoryNodePorts> = {}) {
  const sent: string[] = [];
  const read = <T>(v: T | 'down'): T => { if (v === 'down') throw new Error('no answer'); return v; };
  const ports: HistoryNodePorts = {
    txStatus: async (txid) => read(txs[txid] ?? 'missing'),
    spenderOf: async (coin) => read(spent[coin] ?? { by: null }),
    txHex: async (txid) => { if (txid !== COMMIT.txid) throw new Error('unknown'); return COMMIT.hex; },
    tipHeight: async () => 100,
    blockHeightOf: async () => 95,
    refusalOf: async () => null,
    sendTransaction: async (h) => { sent.push(h); return 'txid'; },
    ...over,
  };
  return { ports, sent };
}
const check = async (entry: CatMintHistoryEntry | InscribeHistoryEntry, n: ReturnType<typeof node>) => {
  const { entry: after, finding } = await checkHistoryEntry(entry, n.ports);
  return [finding, after?.status ?? null];
};
const [C3, C4] = [`${PARENT}:3`, `${PARENT}:4`];

it('coinsOf names every coin of the stored transaction', () => {
  expect(coinsOf(MINT)).toEqual([C3, C4]);
});

describe('a cat mint', () => {
  it.each<[string, Parameters<typeof node>, [string, string]]>([
    ['in the mempool', [{ [MINT.txid]: 'mempool' }], ['waiting', 'pending']],
    ['in a block', [{ [MINT.txid]: 'confirmed' }], ['confirmed', 'confirmed']],
    ['unknown, its coins unspent', [{}], ['missing', 'missing']],
    ['unknown, a coin spent by another in the mempool', [{}, { [C4]: { by: OTHER, height: null } }], ['replaced-unconfirmed', 'missing']],
    ['unknown, a coin spent by another in a block', [{}, { [C4]: { by: OTHER, height: 99 } }], ['replaced-confirmed', 'missing']],
    ['unknown, one coin unreadable and the other spent elsewhere', [{}, { [C3]: 'down', [C4]: { by: OTHER, height: 99 } }], ['replaced-confirmed', 'missing']],
    ['unknown, a coin unreadable', [{}, { [C4]: 'down' }], ['unavailable', 'pending']],
    ['unknown, but its coin is spent by itself', [{}, { [C3]: { by: MINT.txid, height: null } }], ['unavailable', 'pending']],
    ['no answer about it', [{ [MINT.txid]: 'down' }], ['unavailable', 'pending']],
  ])('%s', async (_, answers, expected) => {
    expect(await check(mint, node(...answers))).toEqual(expected);
  });

  const UNCHANGED: [string, string] = ['unavailable', 'pending'];
  const NOT_THERE: [string, string] = ['missing', 'missing'];
  const TWICE: [string, string] = ['replaced-unconfirmed', 'missing'];
  const REFUSALS: Record<keyof typeof CORE_REFUSALS, [string, string]> = {
    'txn-already-in-mempool': UNCHANGED,
    'txn-already-known': UNCHANGED,
    'txn-same-nonwitness-data-in-mempool': UNCHANGED,
    'missing-inputs': UNCHANGED,
    'bad-txns-inputs-missingorspent': UNCHANGED,
    'insufficient fee': TWICE,
    'too many potential replacements': TWICE,
    'replacement-adds-unconfirmed': TWICE,
    'bad-txns-spends-conflicting-tx': TWICE,
    'bip125-replacement-disallowed': TWICE,
    'txn-mempool-conflict': TWICE,
    'min relay fee not met': NOT_THERE,
    'mempool min fee not met': NOT_THERE,
  };
  it('every reason in the table of refusals has its case below', () => {
    expect(Object.keys(REFUSALS)).toEqual(Object.keys(CORE_REFUSALS));
  });

  it.each<[string, string | null | Error, [string, string]]>([
    ...Object.entries(REFUSALS).map(([reason, expected]): [string, string, [string, string]] => [`refuses it with ${reason}`, reason, expected]),
    ['would take it', null, NOT_THERE],
    ['refuses it with a reason that only contains one of the table', 'insufficient fee and mempool min fee not met', UNCHANGED],
    ['refuses it with a name every object has', 'constructor', UNCHANGED],
    ['refuses it with a reason that is not in the table', 'some-new-reason', UNCHANGED],
    ['does not answer', new Error('no answer'), UNCHANGED],
  ])('unknown to the index, its coins unspent there, and the node %s', async (_, refusal, expected) => {
    const asked: string[] = [];
    const refusalOf = async (h: string) => { asked.push(h); if (refusal instanceof Error) throw refusal; return refusal; };
    expect([await check(mint, node({}, {}, { refusalOf })), asked]).toEqual([expected, [MINT.hex]]);
  });

  it('missing inputs end once another transaction in a block has the coin', async () => {
    const refusalOf = async () => 'missing-inputs';
    const spentBy = (spender: CoinSpender) => check(mint, node({}, { [C4]: spender }, { refusalOf }));
    expect([await spentBy({ by: null }), await spentBy({ by: OTHER, height: 99 })]).toEqual([UNCHANGED, ['replaced-confirmed', 'missing']]);
  });

  it.each<[string, Parameters<typeof node>]>([
    ['in the mempool', [{ [MINT.txid]: 'mempool' }]],
    ['in a block', [{ [MINT.txid]: 'confirmed' }]],
    ['replaced', [{}, { [C4]: { by: OTHER, height: null } }]],
    ['unreadable', [{ [MINT.txid]: 'down' }]],
  ])('one that is %s is not put to the node', async (_, [txs, spent]) => {
    const asked: string[] = [];
    await check(mint, node(txs, spent, { refusalOf: async (h) => { asked.push(h); return null; } }));
    expect(asked).toEqual([]);
  });

  it('refused when it was sent: stays so, and is waiting once it shows up after all', async () => {
    const refused = { ...mint, status: 'not-sent' as const };
    expect([await check(refused, node()), await check(refused, node({ [MINT.txid]: 'mempool' }))]).toEqual([['not-sent', 'not-sent'], ['waiting', 'pending']]);
  });

  it('a settled one is not asked for', async () => {
    const done = settledHistoryEntry(mint);
    expect(await checkHistoryEntry(done, node({ [MINT.txid]: 'down' }).ports)).toEqual({ entry: done, finding: 'confirmed' });
  });
});

describe('an inscribe', () => {
  it.each<[string, Parameters<typeof node>, [string, string], number]>([
    ['its reveal in a block', [{ [REVEAL.txid]: 'confirmed' }], ['confirmed', 'confirmed'], 0],
    ['its reveal in the mempool', [{ [REVEAL.txid]: 'mempool' }], ['waiting', 'pending'], 0],
    ['only the commit out: the reveal is sent', [{ [COMMIT.txid]: 'confirmed' }], ['waiting', 'pending'], 1],
    ['neither known', [{}], ['missing', 'commit-missing'], 0],
    ['neither known, its coin spent elsewhere in a block', [{}, { [`${PARENT}:1`]: { by: OTHER, height: 3 } }], ['replaced-confirmed', 'commit-missing'], 0],
    ['the commit unreadable', [{ [COMMIT.txid]: 'down' }], ['unavailable', 'pending'], 0],
  ])('%s', async (_, answers, expected, sends) => {
    const n = node(...answers);
    expect([await check(inscribe, n), n.sent]).toEqual([expected, sends ? [REVEAL.hex] : []]);
  });

  it('a reveal the node refuses leaves the commit alone; one it already holds counts as sent', async () => {
    const refuses = (reveal: 'missing' | 'mempool') => {
      let asked = 0;
      return node({}, {}, {
        txStatus: async (txid) => (txid === COMMIT.txid ? 'mempool' : asked++ === 0 ? 'missing' : reveal),
        sendTransaction: async () => { throw new Error('refused'); },
      });
    };
    expect([await check(inscribe, refuses('missing')), await check(inscribe, refuses('mempool'))]).toEqual([['commit-only', 'commit-only'], ['waiting', 'pending']]);
  });
});

describe('in a block', () => {
  const exportedKept = { ...exported, status: 'confirmed' as const, commit: COMMIT };
  const heightOf = (height: number | null | 'down') => ({ blockHeightOf: async () => { if (height === 'down') throw new Error('no answer'); return height; } });
  it.each<[string, Partial<HistoryNodePorts>, boolean, string | undefined]>([
    ['six deep: settled', heightOf(95), true, undefined],
    ['five deep: the signed transactions stay', heightOf(96), false, undefined],
    ['one deep: they stay', heightOf(100), false, undefined],
    ['above the tip the server names: they stay', heightOf(101), false, undefined],
    ['in no block by the second answer: they stay', heightOf(null), false, undefined],
    ['its height unreadable: they stay', heightOf('down'), false, 'no answer'],
    ['the tip unreadable: they stay', { tipHeight: async () => { throw new Error('no tip'); } }, false, 'no tip'],
  ])('%s', async (_, over, settled, reason) => {
    const n = node({ [MINT.txid]: 'confirmed', [REVEAL.txid]: 'confirmed' }, {}, over);
    const told = { finding: 'confirmed', ...(reason ? { reason } : {}) };
    const kept = (entry: CatMintHistoryEntry | InscribeHistoryEntry) => ({ ...told, entry: settled ? settledHistoryEntry(entry) : { ...entry, status: 'confirmed' } });
    expect(await Promise.all([mint, inscribe, exported].map((e) => checkHistoryEntry(e, n.ports))))
      .toEqual([kept(mint), kept(inscribe), kept(exportedKept)]);
    expect(n.sent).toEqual([]);
  });

  it('an export the node does not hand the commit of stays one until it is settled', async () => {
    const over = { txHex: async () => { throw new Error('unknown'); } };
    const at = async (height: number) => (await checkHistoryEntry(exported, node({ [REVEAL.txid]: 'confirmed' }, {}, { ...over, ...heightOf(height) }).ports)).entry;
    expect([await at(100), await at(95)]).toEqual([exported, settledHistoryEntry(exported)]);
  });

  it('a block that is gone: a mint reads as missing and can be sent again, a reveal goes out', async () => {
    const confirmed = { ...inscribe, status: 'confirmed' as const };
    const n = node({ [COMMIT.txid]: 'mempool' });
    expect([await check({ ...mint, status: 'confirmed' }, n), await check(confirmed, n), n.sent]).toEqual([['missing', 'missing'], ['waiting', 'pending'], [REVEAL.hex]]);
  });
});

describe('an inscribe whose block the index does not have yet', () => {
  it('neither transaction is known there, and the node calls the coins of the commit spent: nothing stored changes', async () => {
    const asked: string[] = [];
    const n = node({}, {}, { refusalOf: async (h) => { asked.push(h); return 'bad-txns-inputs-missingorspent'; } });
    expect([await check(inscribe, n), asked, n.sent]).toEqual([['unavailable', 'pending'], [COMMIT.hex], []]);
  });

  it.each<[string, string, [string, string]]>([
    ['has the reveal in a block', 'sendrawtransaction RPC error: {"code":-27,"message":"Transaction outputs already in utxo set"}', ['waiting', 'pending']],
    ['calls the coins of the reveal spent', 'sendrawtransaction RPC error: {"code":-25,"message":"bad-txns-inputs-missingorspent"}', ['unavailable', 'pending']],
  ])('only the commit is known there, and the node %s', async (_, reason, expected) => {
    const n = node({ [COMMIT.txid]: 'confirmed' }, {}, { sendTransaction: async () => { throw new Error(reason); } });
    expect(await check(inscribe, n)).toEqual(expected);
  });
});

describe('an exported pair', () => {
  it('its commit shows up: the reveal is sent, and the entry holds both from then on', async () => {
    const n = node({ [COMMIT.txid]: 'mempool' });
    expect(await checkHistoryEntry(exported, n.ports)).toEqual({ finding: 'waiting', entry: { ...exported, status: 'pending', commit: COMMIT } });
    expect(n.sent).toEqual([REVEAL.hex]);
  });

  it.each([
    ['another transaction', async () => MINT.hex],
    ['nothing', async () => { throw new Error('no answer'); }],
  ])('the node hands out %s for the commit: the reveal is sent all the same, the entry stays exported', async (_, txHex) => {
    const n = node({ [COMMIT.txid]: 'mempool' }, {}, { txHex });
    expect([await checkHistoryEntry(exported, n.ports), n.sent]).toEqual([{ finding: 'waiting', entry: exported }, [REVEAL.hex]]);
  });

  it.each<[string, CoinSpender | 'down', [string, string | null]]>([
    ['unspent', { by: null }, ['exported', 'exported']],
    ['spent elsewhere in the mempool', { by: OTHER, height: null }, ['exported', 'exported']],
    ['spent elsewhere, 5 confirmations', { by: OTHER, height: 96 }, ['exported', 'exported']],
    ['spent elsewhere, 6 confirmations', { by: OTHER, height: 95 }, ['exported-obsolete', null]],
    ['spent by the commit itself', { by: COMMIT.txid, height: 1 }, ['exported', 'exported']],
    ['unreadable', 'down', ['unavailable', 'exported']],
  ])('its commit unknown, its coin %s: nothing of it is sent to the node', async (_, spender, expected) => {
    const asked: string[] = [];
    const n = node({}, { [`${PARENT}:1`]: spender }, { refusalOf: async (h) => { asked.push(h); return null; } });
    expect([await check(exported, n), asked, n.sent]).toEqual([expected, [], []]);
  });
});
