/**
 * @test-kind unit
 * Real:   OpenSends, the wallet history format, transactions built here
 * Faked:  the node, answering per transaction and coin; the clock
 * Proves: when an entry comes, changes, warns and goes, how often the node is asked, and what is sent
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { BROADCAST_OUTCOME_UNKNOWN_LEAD } from '../cat21-broadcast/broadcast-leads.js';
import { Network } from '../network.js';
import { memoryWalletHistory } from '../testing/inscribe-transport.js';
import type { CoinSpender } from './check-history-entry.js';
import { HISTORY_PARENT_TXID, historyTx } from './history-tx.fixtures.js';
import { ASK_FIRST_MS, KEEP_FIRST_FEE, OPEN_INSCRIBE_REPLACED, OPEN_SEND_REPLACED, OPEN_SEND_SENT, OpenSends, type NewOpenSend, type OpenSendsNode } from './open-sends.js';
import type { WalletHistoryEntry } from './wallet-history.js';
import { refreshWalletHistory } from './wallet-history-store.js';

const [FIRST, SECOND, PLAIN] = [historyTx(1), historyTx(2), historyTx(3)];
const OTHER = 'ef'.repeat(32);
const MINUTE = 60_000;
const transfer: NewOpenSend = { action: 'transfer', state: 'unclear', sentence: 'May be out.', failureCode: 'network-unreachable', network: Network.Mainnet, sendingAddress: 'payer', coins: [`${HISTORY_PARENT_TXID}:3`], txid: PLAIN.txid, isTxidFixed: true };
const inscribe: NewOpenSend = { ...transfer, action: 'inscribe', coins: [`${HISTORY_PARENT_TXID}:1`], txid: FIRST.txid, second: SECOND, contentId: 'content' };

function page() {
  const txs: Record<string, 'mempool' | 'confirmed' | 'down'> = {};
  const spent: Record<string, CoinSpender | Error> = {};
  const asked: string[] = [];
  const sent: string[] = [];
  const refuse: { reason: string | null } = { reason: null };
  /** The block of every confirmed transaction, and the tip. */
  const chain: { block: number | null; tip: number } = { block: 100, tip: 104 };
  const node: OpenSendsNode = {
    txStatus: async (txid) => { asked.push(txid); const s = txs[txid] ?? 'missing'; if (s === 'down') throw new Error('no answer'); return s; },
    spenderOf: async (coin) => { const by = spent[coin] ?? { by: null }; if (by instanceof Error) throw by; return by; },
    txHex: async (txid) => { throw new Error(`no hex of ${txid}`); },
    sendTransaction: async (h) => { if (refuse.reason) throw new Error(refuse.reason); sent.push(h); txs[SECOND.txid] = 'mempool'; return SECOND.txid; },
    blockHeightOf: async () => { if (chain.block === null) throw new Error('no answer'); return chain.block; },
    tipHeight: async () => chain.tip,
  };
  const networks: Network[] = [];
  const open = new OpenSends((network) => { networks.push(network); return node; });
  return { open, node, txs, spent, asked, sent, refuse, chain, networks, states: () => open.list.map((e) => e.state) };
}
const wait = (ms: number) => jest.advanceTimersByTimeAsync(ms);

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

describe('one transaction', () => {
  it('unclear until the node knows it, then sent, and it stays until it is closed', async () => {
    const p = page();
    const heard: string[][] = [];
    p.open.subscribe((list) => heard.push(list.map((e) => e.state)));
    const id = p.open.add(transfer);
    expect(p.open.list).toEqual([{
      id, action: 'transfer', state: 'unclear', sentence: 'May be out.', failureCode: 'network-unreachable', network: Network.Mainnet, sendingAddress: 'payer',
      coins: transfer.coins, txid: PLAIN.txid, replacedTxids: [], second: null, feeWarning: null, amountBack: null, lastError: null,
    }]);
    p.txs[PLAIN.txid] = 'mempool';
    await wait(ASK_FIRST_MS);
    expect(p.open.list[0]).toMatchObject({ state: 'sent', sentence: OPEN_SEND_SENT });
    p.txs[PLAIN.txid] = 'confirmed';
    await wait(30 * MINUTE);
    expect(p.states()).toEqual(['sent']);
    expect(p.open.close(id)).toBe(true);
    expect(p.open.list).toEqual([]);
    expect(heard).toEqual([[], ['unclear'], ['sent'], []]);
  });

  it('no answer changes nothing, and says why in the log field', async () => {
    const p = page();
    p.open.add(transfer);
    p.txs[PLAIN.txid] = 'down';
    await wait(10 * MINUTE);
    expect(p.open.list[0]).toMatchObject({ state: 'unclear', lastError: 'no answer' });
  });

  it.each<[string, Partial<NewOpenSend>, CoinSpender, string]>([
    ['another one in a block spent its coin', {}, { by: OTHER, height: 9 }, 'replaced'],
    ['another one in the mempool spends its coin', {}, { by: OTHER, height: null }, 'unclear'],
    ['its own id is not known', { txid: null }, { by: OTHER, height: 9 }, 'unclear'],
    ['another signature can give it another id', { isTxidFixed: false }, { by: OTHER, height: 9 }, 'unclear'],
  ])('%s', async (_, over, spender, state) => {
    const p = page();
    p.spent[transfer.coins[0]] = spender;
    p.open.add({ ...transfer, ...over });
    await wait(ASK_FIRST_MS);
    expect(p.states()).toEqual([state]);
    expect(p.open.list[0].sentence).toBe(state === 'replaced' ? OPEN_SEND_REPLACED : 'May be out.');
  });

  it('sent becomes unclear only after two answers a minute apart that the node does not know it', async () => {
    const p = page();
    p.txs[PLAIN.txid] = 'mempool';
    p.open.add({ ...transfer, state: 'sent', sentence: undefined });
    await wait(ASK_FIRST_MS);
    expect(p.states()).toEqual(['sent']);
    p.txs[PLAIN.txid] = 'down';
    await wait(5 * MINUTE);
    expect(p.states()).toEqual(['sent']);
    delete p.txs[PLAIN.txid];
    const before = p.asked.length;
    while (p.asked.length === before) await wait(1_000);
    expect(p.states()).toEqual(['sent']);
    while (p.asked.length === before + 1) await wait(1_000);
    expect(p.open.list[0]).toMatchObject({ state: 'unclear', sentence: BROADCAST_OUTCOME_UNKNOWN_LEAD });
  });

  it('asks after 15 s, 30 s, 1, 2 and then every 4 minutes, and not at all without a certain id', async () => {
    const p = page();
    p.open.add({ ...transfer, txid: null });
    await wait(60 * MINUTE);
    expect(p.asked).toEqual([]);
    p.open.add(transfer);
    const at: number[] = [];
    for (let s = 0; s < 20 * 60; s++) { const before = p.asked.length; await wait(1_000); if (p.asked.length > before) at.push(s + 1); }
    expect(at).toEqual([15, 45, 105, 225, 465, 705, 945, 1185]);
  });

  it('leaves five seconds between two entries', async () => {
    const p = page();
    [3, 4, 5].forEach((coin) => p.open.add({ ...transfer, txid: historyTx(coin).txid }));
    await wait(ASK_FIRST_MS);
    expect(p.asked).toHaveLength(1);
    await wait(5_000);
    expect(p.asked).toHaveLength(2);
  });

  it('a success its flow shows is no entry until the flow stops showing it', () => {
    const p = page();
    const id = p.open.add({ ...transfer, state: 'sent' }, { isShown: false });
    expect(p.open.list).toEqual([]);
    p.open.show(id);
    expect(p.states()).toEqual(['sent']);
  });

  it('the same transaction again takes the place of its entry, and each network has its own', () => {
    const p = page();
    const id = p.open.add(transfer);
    expect(p.open.add({ ...transfer, sentence: 'Again.' })).toBe(id);
    expect(p.open.list.map((e) => e.sentence)).toEqual(['Again.']);
    p.open.add({ ...transfer, network: Network.Testnet4 });
    expect(p.open.list).toHaveLength(2);
  });

  it('is asked about on its own network', async () => {
    const p = page();
    p.open.add({ ...transfer, network: Network.Testnet4 });
    await wait(ASK_FIRST_MS);
    expect(p.networks).toEqual([Network.Testnet4]);
  });
});

describe('an inscribe', () => {
  it('is sent only when the node knows both, and the second goes out by itself once the first is known', async () => {
    const p = page();
    p.open.add(inscribe);
    expect(p.open.list[0].second).toEqual({ txid: SECOND.txid, onlyCopy: SECOND.hex });
    await wait(ASK_FIRST_MS);
    expect([p.states(), p.sent]).toEqual([['unclear'], []]);
    p.txs[FIRST.txid] = 'mempool';
    await wait(MINUTE);
    expect([p.states(), p.sent]).toEqual([['sent'], [SECOND.hex]]);
    expect(p.open.list[0].second).toEqual({ txid: SECOND.txid, onlyCopy: null });
  });

  it('a refused second one stays to be copied', async () => {
    const p = page();
    p.txs[FIRST.txid] = 'mempool';
    p.refuse.reason = 'min relay fee not met';
    p.open.add(inscribe);
    await wait(ASK_FIRST_MS);
    expect(p.open.list[0]).toMatchObject({ state: 'unclear', second: { onlyCopy: SECOND.hex }, lastError: 'min relay fee not met' });
  });

  it('the only copy is closed only after the question, and then nothing is sent any more', async () => {
    const p = page();
    const id = p.open.add(inscribe);
    expect(p.open.close(id)).toBe(false);
    expect(p.states()).toEqual(['unclear']);
    expect(p.open.close(id, { losesOnlyCopy: true })).toBe(true);
    expect(p.open.list).toEqual([]);
    p.txs[FIRST.txid] = 'mempool';
    await wait(10 * MINUTE);
    expect(p.sent).toEqual([]);
  });

  it('a pair the history keeps has no only copy', () => {
    const p = page();
    const id = p.open.add({ ...inscribe, isStored: true });
    expect(p.open.list[0].second?.onlyCopy).toBeNull();
    expect(p.open.close(id)).toBe(true);
  });

  describe('the page is needed while only it holds the second transaction', () => {
    const full = async () => { throw new Error('QuotaExceededError'); };

    it('from the unclear outcome on, also once both are out, until a block has the inscription', async () => {
      const p = page();
      p.open.add({ ...inscribe, store: full });
      expect(p.open.isPageNeeded).toBe(true);
      p.txs[FIRST.txid] = 'mempool';
      p.refuse.reason = 'min relay fee not met';
      await wait(MINUTE);
      expect([p.states(), p.sent, p.open.isPageNeeded]).toEqual([['unclear'], [], true]);
      p.refuse.reason = null;
      await wait(5 * MINUTE);
      expect([p.states(), p.sent, p.open.list[0].second?.onlyCopy, p.open.isPageNeeded]).toEqual([['sent'], [SECOND.hex], null, true]);
      p.txs[FIRST.txid] = p.txs[SECOND.txid] = 'confirmed';
      await wait(5 * MINUTE);
      expect([p.states(), p.open.isPageNeeded]).toEqual([['sent'], false]);
    });

    it.each<['mempool' | 'missing', boolean]>([['mempool', false], ['missing', false], ['mempool', true]])('again when the block falls out of the chain (then %s, closed: %s), and at six confirmations nothing is asked any more', async (after, isClosed) => {
      const p = page();
      const heard: boolean[] = [];
      p.txs[FIRST.txid] = p.txs[SECOND.txid] = 'confirmed';
      const id = p.open.add({ ...inscribe, state: 'sent', store: full });
      if (isClosed) p.open.close(id);
      p.open.subscribe(() => heard.push(p.open.isPageNeeded));
      await wait(ASK_FIRST_MS);
      expect(heard).toEqual([true, false]);
      // The first one stays in the mempool: the node loses only the second.
      p.txs[FIRST.txid] = 'mempool';
      if (after === 'mempool') p.txs[SECOND.txid] = 'mempool'; else delete p.txs[SECOND.txid];
      p.refuse.reason = 'min relay fee not met';
      await wait(5 * MINUTE);
      expect(heard.at(-1)).toBe(true);
      p.txs[FIRST.txid] = p.txs[SECOND.txid] = 'confirmed';
      await wait(5 * MINUTE);
      expect(heard.at(-1)).toBe(false);
      const before = p.asked.length;
      await wait(5 * MINUTE);
      expect(p.asked.length).toBeGreaterThan(before);
      p.chain.tip = 105;
      await wait(5 * MINUTE);
      const settled = p.asked.length;
      await wait(30 * MINUTE);
      expect(p.asked.length).toBe(settled);
    });

    it('a success its flow shows, and one that was closed, count though the list does not show them', () => {
      const p = page();
      const id = p.open.add({ ...inscribe, state: 'sent', store: full }, { isShown: false });
      expect([p.open.list, p.open.isPageNeeded]).toEqual([[], true]);
      p.open.show(id);
      expect([p.open.close(id), p.open.list, p.open.isPageNeeded]).toEqual([true, [], true]);
    });

    it('until the browser has stored it, and a listener hears that although nothing else changed', async () => {
      const p = page();
      const heard: boolean[] = [];
      let room = false;
      p.txs[FIRST.txid] = p.txs[SECOND.txid] = 'mempool';
      p.open.add({ ...inscribe, state: 'sent', store: async () => { if (!room) await full(); } });
      p.open.subscribe(() => heard.push(p.open.isPageNeeded));
      await wait(MINUTE);
      expect(heard).toEqual([true]);
      room = true;
      await wait(5 * MINUTE);
      expect(heard).toEqual([true, false]);
    });

    it('not once the person gave it up, nor when another transaction ended it with nothing to get back', async () => {
      const p = page();
      const id = p.open.add({ ...inscribe, store: full });
      p.open.close(id, { losesOnlyCopy: true });
      expect(p.open.isPageNeeded).toBe(false);
      const q = page();
      q.open.add({ ...inscribe, store: full });
      q.spent[inscribe.coins[0]] = { by: OTHER, height: 9 };
      await wait(ASK_FIRST_MS);
      expect([q.states(), q.open.isPageNeeded]).toEqual([['replaced'], false]);
    });

    it.each<[string, (p: ReturnType<typeof page>) => void]>([
      ['a pair the history keeps', (p) => { p.open.add({ ...inscribe, isStored: true, store: full }); }],
      ['a stored success its flow shows', (p) => { p.open.add({ ...inscribe, state: 'sent', isStored: true }, { isShown: false }); }],
      ['a transfer', (p) => { p.open.add({ ...transfer, coins: inscribe.coins }); }],
    ])('never for %s: unclear, sent, lost again, in a block or replaced', async (_, add) => {
      const p = page();
      const heard: boolean[] = [];
      p.open.subscribe(() => heard.push(p.open.isPageNeeded));
      const all = (state: 'mempool' | 'confirmed' | null) => { for (const { txid } of [FIRST, SECOND, PLAIN]) { if (state === null) delete p.txs[txid]; else p.txs[txid] = state; } };
      add(p);
      for (const state of ['mempool', null, 'mempool', 'confirmed'] as const) {
        all(state);
        await wait(10 * MINUTE);
        heard.push(p.open.isPageNeeded);
      }
      const q = page();
      q.open.subscribe(() => heard.push(q.open.isPageNeeded));
      add(q);
      q.spent[inscribe.coins[0]] = { by: OTHER, height: 9 };
      await wait(10 * MINUTE);
      expect(q.states()).toEqual(['replaced']);
      expect(new Set(heard)).toEqual(new Set([false]));
    });
  });

  it('warns before the same content on the same network, and goes on once it is out, until the person closes it as sent', async () => {
    const p = page();
    const warned = () => p.open.openInscribes('content', Network.Mainnet);
    const id = p.open.add({ ...inscribe, isStored: true });
    expect(warned()).toEqual([id]);
    expect(p.open.openInscribes('content', Network.Testnet4)).toEqual([]);
    expect(p.open.openInscribes('other', Network.Mainnet)).toEqual([]);
    p.txs[FIRST.txid] = p.txs[SECOND.txid] = 'mempool';
    await wait(ASK_FIRST_MS);
    expect([p.states(), warned()]).toEqual([['sent'], [id]]);
    p.txs[FIRST.txid] = p.txs[SECOND.txid] = 'confirmed';
    await wait(MINUTE);
    expect(warned()).toEqual([id]);
    const heard = jest.fn();
    p.open.subscribe(heard);
    p.open.close(id);
    expect(warned()).toEqual([]);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('closed while it was unclear, it goes on warning, also once it is in a block', async () => {
    const p = page();
    const id = p.open.add({ ...inscribe, isStored: true });
    p.open.close(id);
    p.txs[FIRST.txid] = 'mempool';
    await wait(ASK_FIRST_MS);
    expect(p.open.openInscribes('content', Network.Mainnet)).toEqual([id]);
    p.txs[FIRST.txid] = p.txs[SECOND.txid] = 'confirmed';
    await wait(10 * MINUTE);
    expect([p.open.list, p.open.openInscribes('content', Network.Mainnet)]).toEqual([[], [id]]);
  });

  it('a success the person saw does not warn, one that turns unclear does, also after it came back', async () => {
    const p = page();
    p.txs[FIRST.txid] = p.txs[SECOND.txid] = 'mempool';
    const id = p.open.add({ ...inscribe, state: 'sent', isStored: true }, { isShown: false });
    await wait(ASK_FIRST_MS);
    expect(p.open.openInscribes('content', Network.Mainnet)).toEqual([]);
    delete p.txs[FIRST.txid];
    delete p.txs[SECOND.txid];
    await wait(10 * MINUTE);
    expect([p.states(), p.open.openInscribes('content', Network.Mainnet)]).toEqual([['unclear'], [id]]);
    p.txs[FIRST.txid] = p.txs[SECOND.txid] = 'mempool';
    await wait(5 * MINUTE);
    expect([p.states(), p.open.openInscribes('content', Network.Mainnet)]).toEqual([['sent'], [id]]);
  });

  it('replaced: its own sentence, no warning before the next one', async () => {
    const p = page();
    p.spent[inscribe.coins[0]] = { by: OTHER, height: 9 };
    p.open.add(inscribe);
    await wait(ASK_FIRST_MS);
    expect(p.open.list[0]).toMatchObject({ state: 'replaced', sentence: OPEN_INSCRIBE_REPLACED, feeWarning: null, second: { onlyCopy: null } });
    expect(p.open.openInscribes('content', Network.Mainnet)).toEqual([]);
  });

  it('warns about the fee of the first one until that is in a block, also while its flow shows the success', async () => {
    const p = page();
    p.txs[FIRST.txid] = p.txs[SECOND.txid] = 'mempool';
    p.open.add({ ...inscribe, state: 'sent' }, { isShown: false });
    await wait(ASK_FIRST_MS);
    expect(p.open.feeWarningOf(FIRST.txid)).toBe(KEEP_FIRST_FEE);
    p.txs[FIRST.txid] = 'confirmed';
    await wait(MINUTE);
    expect(p.open.feeWarningOf(FIRST.txid)).toBeNull();
    expect(p.open.feeWarningOf(PLAIN.txid)).toBeNull();
  });
});

describe('after a reload', () => {
  /** BIP-173's example address and its testnet form. */
  const [MAINNET, TESTNET] = ['bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx'];
  const base = { v: 2 as const, createdAt: 5, recipients: [], payer: MAINNET };
  const mint: WalletHistoryEntry = { ...base, kind: 'cat-mint', tx: PLAIN, status: 'pending' };
  const pair: WalletHistoryEntry = { ...base, kind: 'inscribe', commit: FIRST, reveal: SECOND, inscriptionIds: [`${SECOND.txid}i0`], commitInputs: [`${HISTORY_PARENT_TXID}:1`], contentId: 'content', status: 'pending' };
  const reload = async (p: ReturnType<typeof page>, ...entries: WalletHistoryEntry[]) => {
    const history = memoryWalletHistory();
    await history.storage.save(entries);
    await p.open.adopt(history, Network.Mainnet, null);
  };

  it('what the node does not know is there once the page is ready', async () => {
    const p = page();
    await reload(p, mint, pair);
    expect(p.open.list.map((e) => [e.action, e.state, e.sentence, e.sendingAddress]).sort()).toEqual([
      ['inscribe', 'unclear', BROADCAST_OUTCOME_UNKNOWN_LEAD, MAINNET], ['mint', 'unclear', BROADCAST_OUTCOME_UNKNOWN_LEAD, MAINNET],
    ]);
    expect(p.open.openInscribes('content', Network.Mainnet)).toHaveLength(1);
  });

  it('so is what the node gives no answer about', async () => {
    const p = page();
    p.txs[PLAIN.txid] = 'down';
    await reload(p, mint);
    expect(p.states()).toEqual(['unclear']);
  });

  it('no advice about the fee of a first transaction while another one spends its coin, and again once the coin is free', async () => {
    const p = page();
    const coin = `${HISTORY_PARENT_TXID}:1`;
    p.spent[coin] = { by: OTHER, height: null };
    await reload(p, pair);
    expect([p.states(), p.open.feeWarningOf(FIRST.txid), p.open.list[0].feeWarning]).toEqual([['unclear'], null, null]);
    expect(p.open.openInscribes('content', Network.Mainnet)).toHaveLength(1);
    p.spent[coin] = new Error('no answer');
    await wait(10 * MINUTE);
    expect([p.open.list[0].lastError, p.open.feeWarningOf(FIRST.txid)]).toEqual(['no answer', null]);
    p.spent[coin] = { by: null };
    await wait(10 * MINUTE);
    expect(p.open.feeWarningOf(FIRST.txid)).toBe(KEEP_FIRST_FEE);
    p.spent[coin] = { by: OTHER, height: null };
    await wait(10 * MINUTE);
    expect(p.open.feeWarningOf(FIRST.txid)).toBeNull();
    p.txs[FIRST.txid] = 'mempool';
    p.refuse.reason = 'too low';
    await wait(10 * MINUTE);
    expect([p.states(), p.open.feeWarningOf(FIRST.txid)]).toEqual([['unclear'], KEEP_FIRST_FEE]);
  });

  it('the advice stays while nobody can say who spends the coin', async () => {
    const p = page();
    p.spent[`${HISTORY_PARENT_TXID}:1`] = new Error('no answer');
    await reload(p, pair);
    expect(p.open.feeWarningOf(FIRST.txid)).toBe(KEEP_FIRST_FEE);
  });

  it('what the node knows is left to the history, and an inscribe still warns', async () => {
    const p = page();
    p.txs[PLAIN.txid] = p.txs[SECOND.txid] = 'mempool';
    await reload(p, mint, pair);
    expect(p.open.list).toEqual([]);
    expect(p.open.openInscribes('content', Network.Mainnet)).toHaveLength(1);
  });

  it('an inscribe that goes out while the page is open stays in the list and warns until it is closed', async () => {
    const p = page();
    await reload(p, pair);
    expect(p.states()).toEqual(['unclear']);
    p.txs[FIRST.txid] = p.txs[SECOND.txid] = 'mempool';
    await wait(MINUTE);
    expect([p.states(), p.open.openInscribes('content', Network.Mainnet)]).toEqual([['sent'], [p.open.list[0].id]]);
    p.open.close(p.open.list[0].id);
    expect([p.states(), p.open.openInscribes('content', Network.Mainnet)]).toEqual([[], []]);
  });

  it.each<[string, number | null, number, 'pending' | 'confirmed', number]>([
    ['five confirmations', 100, 104, 'pending', 1], ['five, and the history knows its block', 100, 104, 'confirmed', 1],
    ['six confirmations', 100, 105, 'pending', 0], ['six, and the history knows its block', 100, 105, 'confirmed', 0],
    ['no answer about the depth', null, 105, 'pending', 1],
  ])('in a block, an inscribe warns until that is deep enough: %s', async (_, block, tip, status, warnings) => {
    const p = page();
    Object.assign(p.chain, { block, tip });
    p.txs[FIRST.txid] = p.txs[SECOND.txid] = 'confirmed';
    await reload(p, { ...pair, status });
    expect([p.open.list, p.open.openInscribes('content', Network.Mainnet).length]).toEqual([[], warnings]);
  });

  it('nothing comes from entries that were never sent, are settled, or are a mint in a block', async () => {
    const p = page();
    const idOnly = ({ txid }: { txid: string }) => ({ txid, hex: null });
    await reload(p, { ...pair, status: 'not-sent' }, { ...mint, status: 'confirmed' }, { ...pair, commit: idOnly(SECOND), reveal: idOnly(FIRST), status: 'confirmed' });
    expect([p.open.list, p.asked, p.open.openInscribes('content', Network.Mainnet)]).toEqual([[], [], []]);
  });

  it('an exported pair only warns', async () => {
    const p = page();
    await reload(p, { ...pair, commit: { txid: FIRST.txid, hex: null }, status: 'exported' });
    expect(p.open.list).toEqual([]);
    expect(p.open.openInscribes('content', Network.Mainnet)).toHaveLength(1);
  });

  describe('the first one went out from elsewhere, and the history asks at the same moment', () => {
    /** Both readers start in the same step; the node answers a send only when it is told to. */
    const bothAsk = async () => {
      const p = page();
      p.txs[FIRST.txid] = 'mempool';
      const posted: string[] = [];
      const answers: ((refusal: string | null) => void)[] = [];
      p.node.sendTransaction = (h) => new Promise((resolve, reject) => {
        posted.push(h);
        answers.push((refusal) => {
          if (refusal !== null) return reject(new Error(refusal));
          p.txs[SECOND.txid] = 'mempool';
          resolve(SECOND.txid);
        });
      });
      const history = memoryWalletHistory();
      await history.storage.save([pair]);
      const ports = { ...p.node, txHex: async () => FIRST.hex!, refusalOf: async () => null }; // why: the fixture always holds its bytes
      const adopted = p.open.adopt(history, Network.Mainnet, null);
      const refreshed = refreshWalletHistory(history, ports);
      await wait(0);
      return { p, posted, answers, adopted, refreshed, history, ports };
    };

    it('the second one goes out once, and both know it is out', async () => {
      const { p, posted, answers, adopted, refreshed } = await bothAsk();
      answers.forEach((answer) => answer(null));
      await adopted;
      expect(posted).toEqual([SECOND.hex]);
      expect((await refreshed).entries).toMatchObject([{ status: 'pending' }]);
      expect(p.open.list).toEqual([]);
    });

    it('refused: both hear why, and the next question sends it again', async () => {
      const { p, posted, answers, adopted, refreshed, history, ports } = await bothAsk();
      answers.forEach((answer) => answer('min relay fee not met'));
      await adopted;
      expect(posted).toEqual([SECOND.hex]);
      expect((await refreshed).entries).toMatchObject([{ status: 'commit-only' }]);
      expect(p.open.list).toMatchObject([{ state: 'unclear', lastError: 'min relay fee not met' }]);
      const again = refreshWalletHistory(history, ports);
      await wait(0);
      expect(posted).toEqual([SECOND.hex, SECOND.hex]);
      answers[1](null);
      expect((await again).entries).toMatchObject([{ status: 'pending' }]);
    });
  });

  it('each network takes its own: the warning is there on both, and only there', async () => {
    const p = page();
    const history = memoryWalletHistory();
    const other: WalletHistoryEntry = { ...pair, commit: SECOND, reveal: PLAIN, contentId: 'other', payer: TESTNET };
    await history.storage.save([pair, other]);
    await p.open.adopt(history, Network.Mainnet, null);
    await p.open.adopt(history, Network.Testnet3, null);
    const warned = (id: string) => [Network.Mainnet, Network.Testnet3].map((n) => p.open.openInscribes(id, n).length);
    expect([warned('content'), warned('other')]).toEqual([[1, 0], [0, 1]]);
  });

  it('one without a payer is taken by every network that is asked for', async () => {
    const p = page();
    const history = memoryWalletHistory();
    await history.storage.save([{ ...pair, payer: null }]);
    await p.open.adopt(history, Network.Mainnet, null);
    await p.open.adopt(history, Network.Testnet3, null);
    expect([Network.Mainnet, Network.Testnet3].map((n) => p.open.openInscribes('content', n).length)).toEqual([1, 1]);
  });

  it('is read once, and what this page sent itself stays its own', async () => {
    const p = page();
    p.open.add(transfer);
    await reload(p, mint);
    await reload(p, pair);
    expect(p.open.list.map((e) => e.action)).toEqual(['transfer']);
  });
});
