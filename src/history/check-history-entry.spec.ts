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
import { confirmedHistoryEntry, type CatMintHistoryEntry, type InscribeHistoryEntry } from './wallet-history.js';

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

  it('refused when it was sent: stays so, and is waiting once it shows up after all', async () => {
    const refused = { ...mint, status: 'not-sent' as const };
    expect([await check(refused, node()), await check(refused, node({ [MINT.txid]: 'mempool' }))]).toEqual([['not-sent', 'not-sent'], ['waiting', 'pending']]);
  });

  it('a confirmed one is not asked for', async () => {
    const done = confirmedHistoryEntry(mint);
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
  ])('its commit unknown, its coin %s', async (_, spender, expected) => {
    expect(await check(exported, node({}, { [`${PARENT}:1`]: spender }))).toEqual(expected);
  });
});
