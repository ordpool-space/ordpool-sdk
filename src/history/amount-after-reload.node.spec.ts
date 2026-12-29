/**
 * @test-kind unit
 * Real:   OpenSends, the wallet history with its store and check, WayBack, RevealRemaker, keys and signatures
 * Faked:  the node, one mempool and chain by hand; the clock; what is on a coin
 * Proves: that the page that sent it and one loaded later get the amount of an impossible inscribe back with the stored key, follows it
 *         until it is final, and that the key goes then and not before; that nothing is offered while the
 *         inscription can still go through or when the key does not fit
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import * as btc from '@scure/btc-signer';
import { hex } from '@scure/base';

import { forgetOwnSpendsForTests } from '../cat21-core/own-spends.js';
import { WayBack, type CoinReader } from '../inscribe/amount-back.js';
import { BEFORE_THE_SAT, COIN, OTHER, PARENT, PARSE, amount, at, built, change, commit, commitHex, oneTimeKey, ordinals, ordinalsAddress, outputsOf, pair, pay, payment, paymentAddress, recipientAddress, reveal, withChosenSat, withParent } from '../inscribe/set-aside.fixtures.js';
import { normalizeInscriptionId } from '../cat21-core/inscription-id.js';
import { pairKeeper } from '../inscribe/keep-pair.js';
import { txidOf } from '../inscribe/wire-txid.js';
import { Network } from '../network.js';
import { memoryWalletHistory } from '../testing/inscribe-transport.js';
import { coinsOf, type CoinSpender, type HistoryNodePorts } from './check-history-entry.js';
import { historySentence } from './history-sentences.js';
import { AMOUNT_BACK_SENT, OPEN_INSCRIBE_AMOUNT_LEFT, OPEN_INSCRIBE_REMADE, OpenSends, ASK_FIRST_MS, SENT_GONE_MS } from './open-sends.js';
import type { InscribeHistoryEntry } from './wallet-history.js';
import { loadWalletHistory, recordWalletHistory, refreshWalletHistory } from './wallet-history-store.js';

const TIP = 100;
const ENTRY: InscribeHistoryEntry = {
  v: 2, kind: 'inscribe', createdAt: 5, recipients: [recipientAddress], payer: paymentAddress, ordinalsAddress, ...pair, inscriptionIds: [`${reveal.txid}i0`], contentId: 'content', oneTimeKey, status: 'pending',
};
const reader: CoinReader = {
  scan: { classify: async () => 'clean' },
  catUtxoContent: { inspectCatUtxo: async () => ({ indexed: true, spent: false, runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, assets: [] }) },
};

/** What the node knows: transactions with their block, null in the mempool. A coin is spent by whatever of them spends it. */
function chain() {
  const known = new Map<string, { signed: string; height: number | null }>();
  const refuse: { reason: string | null } = { reason: null };
  const sent: string[] = [];
  const add = (signed: string, height: number | null = null) => { known.set(txidOf(signed), { signed, height }); return txidOf(signed); };
  const spenderOf = async (coin: string): Promise<CoinSpender> => {
    for (const [by, { signed, height }] of known) if (coinsOf({ txid: by, hex: signed }).includes(coin)) return { by, height };
    return { by: null };
  };
  const node: HistoryNodePorts = {
    txStatus: async (txid) => { const tx = known.get(txid); return !tx ? 'missing' : tx.height === null ? 'mempool' : 'confirmed'; },
    spenderOf,
    txHex: async (txid) => { const tx = known.get(txid); if (!tx) throw new Error('unknown'); return tx.signed; },
    tipHeight: async () => TIP,
    blockHeightOf: async (txid) => known.get(txid)?.height ?? null,
    refusalOf: async () => 'txn-mempool-conflict',
    sendTransaction: async (signed) => {
      if (refuse.reason !== null) throw new Error(refuse.reason);
      for (const coin of coinsOf({ txid: '', hex: signed })) if ((await spenderOf(coin)).by !== null) throw new Error('bad-txns-inputs-missingorspent');
      sent.push(signed);
      return add(signed);
    },
  };
  return { known, refuse, sent, add, node };
}

/** A browser that kept these entries, and the pages it loads one after the other. */
async function browser(...entries: InscribeHistoryEntry[]) {
  const c = chain();
  const history = memoryWalletHistory();
  for (const e of entries) await recordWalletHistory(history.storage, e);
  const stores = { storage: history.storage, earlier: null };
  const load = async (reads = reader) => {
    forgetOwnSpendsForTests();
    const open = new OpenSends(() => c.node);
    await open.adopt(stores, Network.Mainnet, reads);
    return open;
  };
  const stored = () => history.entries.flatMap((e) => (e.kind === 'inscribe' ? [e] : []));
  return { ...c, history, load, stored, refresh: () => refreshWalletHistory(stores, c.node), list: () => loadWalletHistory(stores) };
}

/** The spender of the parent of `withParent`. */
const PARENT_GONE = pay([{ ...PARENT, value: 700 }], [{ script: payment.script, amount: 600n }]);
const TOO_LITTLE = pay([COIN], [{ ...amount, amount: 9_000n }, change]);
const OTHER_SATS = pay([OTHER, COIN], [amount, change]);

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

it.each<[string, InscribeHistoryEntry, [string, number][], number]>([
  ['the first one was replaced and pays too little', ENTRY, [[TOO_LITTLE, 90]], 9_000],
  ['the first one was replaced and pays with other sats', ENTRY, [[OTHER_SATS, 90]], Number(amount.amount)],
  ['the same of one that was exported, so only its coins are known', { ...ENTRY, status: 'exported', commit: { txid: commit.txid, hex: null } }, [[TOO_LITTLE, 90]], 9_000],
  ['the first one is in a block, and the parent was spent elsewhere', { ...ENTRY, ...withParent }, [[commitHex, 80], [PARENT_GONE, 90]], Number(amount.amount)],
])('%s: a page loaded later offers the amount, and a click brings it to the paying address', async (_, entry, blocks, value) => {
  const b = await browser(entry);
  for (const [tx, height] of blocks) b.add(tx, height);
  const open = await b.load();
  expect(open.list).toMatchObject([{ state: 'replaced', sentence: OPEN_INSCRIBE_AMOUNT_LEFT, amountBack: 'offered', txid: entry.commit.txid }]);
  const { id } = open.list[0];
  const preview = await open.previewAmountBack(id, 2);
  expect(preview).toMatchObject({ address: paymentAddress, blocked: null, assetConsentRequest: null });
  expect((preview?.amountSats ?? 0) + (preview?.feeSats ?? 0)).toBe(value);
  expect(b.sent).toEqual([]);

  const txid = await open.getAmountBack(id, 2);
  expect(b.sent.map(txidOf)).toEqual([txid]);
  expect(outputsOf(btc.Transaction.fromRaw(hex.decode(b.sent[0]), PARSE))).toEqual([{ script: payment.script, amount: BigInt(preview?.amountSats ?? 0) }]);
  expect(b.stored()).toMatchObject([{ oneTimeKey, amountBack: { txid, hex: b.sent[0] } }]);

  // The next page knows that it is on its way, and sends it again when the node lost it.
  expect((await b.load()).list).toMatchObject([{ state: 'sent', sentence: AMOUNT_BACK_SENT, amountBack: 'sent', txid }]);
  b.known.delete(txid);
  expect((await b.load()).list).toMatchObject([{ state: 'sent', amountBack: 'sent', txid }]);
  expect(b.sent).toEqual([b.sent[0], b.sent[0]]);
});

it('an inscription is on it: the stored entry alone names the ordinals address it goes to', async () => {
  const b = await browser(ENTRY);
  b.add(TOO_LITTLE, 90);
  const inscriptionId = normalizeInscriptionId(`${'a'.repeat(64)}i0`);
  const open = await b.load({
    scan: { classify: async () => ({ verdict: 'has-assets', assets: { inscriptionIds: [inscriptionId], runeNames: [], runeBalances: null, catIds: [], cats: [], catSat: null, rareSat: null, rareSats: [], moreRareSats: false, incomplete: false } }) },
    catUtxoContent: { inspectCatUtxo: async (o) => ({ indexed: true, spent: false, runeNames: [], runeBalances: null, rareSats: [], moreRareSats: false, assets: [{ kind: 'inscription', inscriptionId, number: null, sat: null, satpoint: `${o}:0` }] }) },
  });
  expect(await open.previewAmountBack(open.list[0].id, 2)).toMatchObject({ address: ordinalsAddress, assetConsentRequest: null, blocked: null });
  await open.getAmountBack(open.list[0].id, 2);
  expect(outputsOf(btc.Transaction.fromRaw(hex.decode(b.sent[0]), PARSE))).toMatchObject([{ script: ordinals.script }]);
});

it('an entry that does not name both addresses of the wallet: nothing is offered', async () => {
  for (const missing of [{ ordinalsAddress: undefined }, { payer: null }]) {
    const b = await browser({ ...ENTRY, ...missing });
    b.add(TOO_LITTLE, 90);
    expect((await b.load()).list.filter((e) => e.amountBack !== null)).toEqual([]);
  }
});

it('stored before it is sent', async () => {
  const b = await browser(ENTRY);
  b.add(TOO_LITTLE, 90);
  const open = await b.load();
  const { sendTransaction } = b.node;
  const storedThen: (string | undefined)[] = [];
  b.node.sendTransaction = async (signed) => { storedThen.push(b.stored()[0].amountBack?.hex); return sendTransaction(signed); };
  await open.getAmountBack(open.list[0].id, 2);
  expect(storedThen).toEqual(b.sent);
});

it('a browser that cannot store it: the person gets the amount all the same', async () => {
  const b = await browser(ENTRY);
  b.add(TOO_LITTLE, 90);
  const open = await b.load();
  b.history.storage.save = async () => { throw new Error('QuotaExceededError'); };
  await open.getAmountBack(open.list[0].id, 2);
  expect(b.sent).toHaveLength(1);
  expect(open.list).toMatchObject([{ amountBack: 'sent', lastError: 'QuotaExceededError' }]);
});

it('refused by the node: nothing says that it is on its way, and a later page offers it again', async () => {
  const b = await browser(ENTRY);
  b.add(TOO_LITTLE, 90);
  const open = await b.load();
  b.refuse.reason = 'min relay fee not met';
  await expect(open.getAmountBack(open.list[0].id, 0.1)).rejects.toMatchObject({ message: 'min relay fee not met' });
  expect(b.stored()[0].amountBack).toBeUndefined();
  expect(b.stored()[0].oneTimeKey).toBe(oneTimeKey);
  b.refuse.reason = null;
  const later = await b.load();
  await later.getAmountBack(later.list[0].id, 2);
  expect(b.sent).toHaveLength(1);
});

it('closed without getting it: a later page offers it again', async () => {
  const b = await browser(ENTRY);
  b.add(TOO_LITTLE, 90);
  const open = await b.load();
  expect([open.close(open.list[0].id), open.list]).toEqual([true, []]);
  expect((await b.load()).list).toMatchObject([{ amountBack: 'offered' }]);
});

it.each<[string, InscribeHistoryEntry, [string, number][]]>([
  ['the first transaction was replaced by one that pays too little', ENTRY, [[TOO_LITTLE, 50]]],
  ['the parent was spent elsewhere', { ...ENTRY, ...withParent }, [[commitHex, 50], [PARENT_GONE, 51]]],
])('the page that showed the success, where only the history holds the second transaction: %s, and the amount is offered', async (_, entry, blocks) => {
  const b = await browser(entry);
  const open = new OpenSends(() => b.node);
  open.add({
    action: 'inscribe', state: 'sent', network: Network.Mainnet, sendingAddress: paymentAddress, coins: [at(COIN)], txid: commit.txid, isTxidFixed: true,
    second: { txid: entry.reveal.txid, hex: null }, isStored: true, contentId: 'content', wayBack: WayBack.ofEntry(entry, b.history.storage, Network.Mainnet, reader),
  }, { isShown: false });
  for (const [signed, height] of blocks) b.add(signed, height);
  await jest.advanceTimersByTimeAsync(4 * SENT_GONE_MS);
  expect(open.list).toMatchObject([{ state: 'replaced', sentence: OPEN_INSCRIBE_AMOUNT_LEFT, amountBack: 'offered' }]);
  await open.getAmountBack(open.list[0].id, 2);
  expect(b.sent).toHaveLength(1);
  expect(b.stored()[0].amountBack?.hex).toBe(b.sent[0]);
});

describe('the browser had no room for the pair, and the inscription is impossible', () => {
  const whose = { inscriptionCount: 1, recipients: [recipientAddress], payer: paymentAddress, ordinalsAddress, contentId: 'content', oneTimeKey };
  async function page() {
    const b = await browser();
    const { save } = b.history.storage;
    b.history.storage.save = async () => { throw new Error('QuotaExceededError'); };
    b.add(TOO_LITTLE, 90);
    const open = new OpenSends(() => b.node);
    const keep = pairKeeper(b.history.storage, whose);
    const id = open.add({
      action: 'inscribe', state: 'unclear', network: Network.Mainnet, sendingAddress: paymentAddress, coins: [at(COIN)], txid: commit.txid, isTxidFixed: true,
      second: reveal, isStored: false, store: () => keep({ commit: { txid: commit.txid, hex: commitHex }, reveal: { txid: reveal.txid, hex: reveal.hex } }), contentId: 'content', wayBack: WayBack.ofEntry(ENTRY, b.history.storage, Network.Mainnet, reader),
    });
    await jest.advanceTimersByTimeAsync(ASK_FIRST_MS);
    expect(open.list).toMatchObject([{ amountBack: 'offered' }]);
    expect(b.stored()).toEqual([]);
    const giveRoom = () => { b.history.storage.save = save; };
    return { ...b, open, id, giveRoom, makeRoom: async () => { giveRoom(); await jest.advanceTimersByTimeAsync(5 * 60_000); } };
  }

  it.each([false, true])('once there is room the next page offers the amount too, with the entry closed: %s', async (isClosed) => {
    const p = await page();
    if (isClosed) expect([p.open.close(p.id), p.open.list]).toEqual([true, []]);
    await p.makeRoom();
    expect(p.stored()).toMatchObject([{ oneTimeKey, commit: { txid: commit.txid } }]);
    expect((await p.load()).list).toMatchObject([{ amountBack: 'offered' }]);
  });

  it('it was sent before there was room: the next page follows it', async () => {
    const p = await page();
    const txid = await p.open.getAmountBack(p.id, 2);
    expect(p.stored()).toEqual([]);
    await p.makeRoom();
    expect(p.stored()).toMatchObject([{ oneTimeKey, amountBack: { txid } }]);
    expect((await p.load()).list).toMatchObject([{ amountBack: 'sent', txid }]);
  });

  it('there is room again at the click: the pair is stored before the amount goes', async () => {
    const p = await page();
    void p.makeRoom();
    const txid = await p.open.getAmountBack(p.id, 2);
    expect(p.stored()).toMatchObject([{ oneTimeKey, amountBack: { txid } }]);
  });

  it.each([false, true])('the page is needed while the amount is offered, until it is stored, with the entry closed: %s', async (isClosed) => {
    const p = await page();
    if (isClosed) p.open.close(p.id);
    expect(p.open.isPageNeeded).toBe(true);
    await p.makeRoom();
    expect(p.open.isPageNeeded).toBe(false);
  });

  it.each<['sent' | 'unclear', string]>([['sent', 'on its way'], ['unclear', 'and the answer got lost']])('%s, %s, and the entry is closed: the page is needed and stores it as soon as there is room', async (state) => {
    const p = await page();
    if (state === 'unclear') {
      const noAnswer = async () => { throw new Error('Failed to fetch'); };
      Object.assign(p.node, { txStatus: noAnswer, sendTransaction: noAnswer });
      await expect(p.open.getAmountBack(p.id, 2)).rejects.toMatchObject({ message: 'Failed to fetch' });
    } else {
      await p.open.getAmountBack(p.id, 2);
    }
    const [{ txid }] = p.open.list;
    expect(p.open.list).toMatchObject([{ state, amountBack: 'sent' }]);
    expect([p.open.close(p.id), p.open.list, p.open.isPageNeeded]).toEqual([true, [], true]);
    await p.makeRoom();
    expect(p.stored()).toMatchObject([{ oneTimeKey, amountBack: { txid } }]);
    expect(p.open.isPageNeeded).toBe(false);
  });

  it('on its way: the page is needed until a block has it', async () => {
    const p = await page();
    await p.open.getAmountBack(p.id, 2);
    expect(p.open.isPageNeeded).toBe(true);
    p.add(p.sent[0], TIP);
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect([p.stored(), p.open.isPageNeeded]).toEqual([[], false]);
    // The block falls out of the chain.
    p.add(p.sent[0]);
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(p.open.isPageNeeded).toBe(true);
  });

  it('there is room again at a click the node refuses: a listener hears at once that the page is not needed', async () => {
    const p = await page();
    const heard: boolean[] = [];
    p.open.subscribe(() => heard.push(p.open.isPageNeeded));
    p.giveRoom();
    p.refuse.reason = 'min relay fee not met';
    await expect(p.open.getAmountBack(p.id, 0.1)).rejects.toMatchObject({ message: 'min relay fee not met' });
    expect(heard).toEqual([true, false]);
    expect(p.stored()).toMatchObject([{ oneTimeKey }]);
  });
});

it('a stored pair: the page is never needed, whether the amount is offered, on its way or in a block', async () => {
  const b = await browser(ENTRY);
  b.add(TOO_LITTLE, 90);
  const open = await b.load();
  const heard: boolean[] = [];
  open.subscribe(() => heard.push(open.isPageNeeded));
  expect(open.list).toMatchObject([{ amountBack: 'offered' }]);
  await open.getAmountBack(open.list[0].id, 2);
  b.add(b.sent[0], TIP - 5);
  await jest.advanceTimersByTimeAsync(5 * 60_000);
  heard.push(open.isPageNeeded);
  expect(new Set(heard)).toEqual(new Set([false]));
});

describe('nothing is offered', () => {
  it('while the replacement waits for its block', async () => {
    const b = await browser(ENTRY);
    b.add(TOO_LITTLE);
    expect((await b.load()).list).toMatchObject([{ amountBack: null }]);
  });

  it('while the first one is out and the second one is accepted', async () => {
    const b = await browser({ ...ENTRY, ...withParent });
    b.add(commitHex, 90);
    expect((await b.load()).list).toEqual([]);
    expect(b.sent).toEqual([withParent.reveal.hex]);
  });

  it('with a key that does not fit the output, and the entry stays as it is', async () => {
    const b = await browser({ ...ENTRY, oneTimeKey: '1f'.repeat(32) });
    b.add(TOO_LITTLE, 90);
    expect((await b.load()).list).toEqual([]);
    await b.refresh();
    expect(b.stored()).toMatchObject([{ oneTimeKey: '1f'.repeat(32), reveal }]);
    expect(b.stored()[0].amountWaits).toBeUndefined();
  });
});

describe('only the fee was raised while no page was open', () => {
  const RAISED = pay([COIN], [amount, { ...change, amount: change.amount - 2_000n }]);

  it('the second one is made again and sent', async () => {
    const b = await browser(ENTRY);
    const by = b.add(RAISED);
    const open = await b.load();
    expect(open.list).toMatchObject([{ state: 'sent', sentence: OPEN_INSCRIBE_REMADE, txid: by, amountBack: null }]);
    expect(b.sent).toHaveLength(1);
    expect(b.stored().map((e) => [e.commit.txid, e.oneTimeKey])).toEqual([[by, oneTimeKey], [commit.txid, oneTimeKey]]);

    // Both pairs are stored now, and the next page follows only the one that counts.
    const next = await b.load();
    expect(next.openInscribes('content', Network.Mainnet)).toHaveLength(1);
    expect(b.sent).toHaveLength(1);
  });

  it.each<[string, InscribeHistoryEntry, string]>([
    ['whose second transaction spends a parent too', { ...ENTRY, ...withParent }, RAISED],
    ['with a chosen sat', { ...ENTRY, ...withChosenSat }, pay([COIN], [BEFORE_THE_SAT, amount, { ...change, amount: change.amount - 4_000n }])],
  ])('not for one %s: nothing is sent, and from its block on the amount is offered', async (_, entry, raised) => {
    const b = await browser(entry);
    b.add(raised);
    const [waiting] = (await b.load()).list;
    expect(waiting).toMatchObject({ state: 'unclear', amountBack: null, lastError: null });
    b.add(raised, 50);
    expect((await b.load()).list).toMatchObject([{ state: 'replaced', amountBack: 'offered', lastError: null }]);
    const { entries: [kept], checked } = await b.refresh();
    expect(historySentence(kept, checked[entry.commit.txid]?.finding)).toEqual({ sentence: OPEN_INSCRIBE_AMOUNT_LEFT, action: null });
    expect(b.sent).toEqual([]);
  });

  it('replaced once more by one that pays too little: the amount is offered once, though two pairs could get it', async () => {
    const b = await browser(ENTRY);
    b.add(RAISED);
    await b.load();
    b.known.clear();
    b.add(TOO_LITTLE, 90);
    expect((await b.load()).list).toMatchObject([{ amountBack: 'offered' }]);
  });
});

describe('the wallet history', () => {
  const say = async (b: Awaited<ReturnType<typeof browser>>) => {
    const { entries, checked } = await b.refresh();
    return entries.map((e) => historySentence(e, checked[e.kind === 'inscribe' ? e.commit.txid : '']?.finding));
  };

  it.each<[string, InscribeHistoryEntry, [string, number][]]>([
    ['replaced', ENTRY, [[TOO_LITTLE, 50]]],
    ['exported and replaced long ago', { ...ENTRY, status: 'exported', commit: { txid: commit.txid, hex: null } }, [[TOO_LITTLE, 50]]],
    ['the parent is gone', { ...ENTRY, ...withParent }, [[commitHex, 50], [PARENT_GONE, 50]]],
  ])('%s: it says that the amount can be fetched, keeps the key and offers no button that removes it', async (_, entry, blocks) => {
    const b = await browser(entry);
    for (const [tx, height] of blocks) b.add(tx, height);
    expect(await say(b)).toEqual([{ sentence: OPEN_INSCRIBE_AMOUNT_LEFT, action: null }]);
    expect(b.stored()[0].oneTimeKey).toBe(oneTimeKey);
    expect(JSON.stringify((await b.list()).entries)).not.toContain(oneTimeKey);
  });

  it('only the fee was raised and the page has not sent the second one again yet: still open, with its key and no button that removes it', async () => {
    const b = await browser(ENTRY);
    b.add(pay([COIN], [amount, { ...change, amount: change.amount - 2_000n }]), 50);
    expect(await say(b)).toEqual([{ sentence: 'Another transaction spends the same coin. We are waiting to see which one is confirmed.', action: null }]);
    expect(b.stored()[0].amountWaits).toBeUndefined();
    expect(b.stored()[0].oneTimeKey).toBe(oneTimeKey);
  });

  it('on its way: kept with its key at five confirmations, gone at six, and the key goes from the other pair of the inscribe too', async () => {
    const other = { ...ENTRY, createdAt: 4, commit: { txid: txidOf(OTHER_SATS), hex: OTHER_SATS }, commitInputs: [at(OTHER), at(COIN)] };
    const b = await browser(other, ENTRY);
    b.add(TOO_LITTLE, 90);
    const open = await b.load();
    const txid = await open.getAmountBack(open.list[0].id, 2);
    const back = b.sent[0];
    const holder = b.stored().find((e) => e.amountBack)?.commit.txid;
    expect((await say(b)).map((s) => s.sentence)).toContain(AMOUNT_BACK_SENT);
    b.known.set(txid, { signed: back, height: TIP - 4 });
    await b.refresh();
    expect(b.stored().map((e) => e.oneTimeKey)).toEqual([oneTimeKey, oneTimeKey]);
    b.known.set(txid, { signed: back, height: TIP - 5 });
    await b.refresh();
    expect(b.stored().map((e) => [e.commit.txid === holder, e.oneTimeKey])).toEqual([[false, undefined]]);
  });

  it('lost by the node: sent again', async () => {
    const b = await browser(ENTRY);
    b.add(TOO_LITTLE, 90);
    const open = await b.load();
    b.known.delete(await open.getAmountBack(open.list[0].id, 2));
    await b.refresh();
    expect(b.sent).toEqual([b.sent[0], b.sent[0]]);
  });

  it('a click while the node is asked is not overwritten by the answer', async () => {
    const b = await browser(ENTRY);
    b.add(TOO_LITTLE, 90);
    const open = await b.load();
    const { txStatus } = b.node;
    b.node.txStatus = async (txid) => {
      b.node.txStatus = txStatus;
      const answer = await txStatus(txid);
      await open.getAmountBack(open.list[0].id, 2);
      return answer;
    };
    await b.refresh();
    expect(b.stored()[0].amountBack?.hex).toBe(b.sent[0]);
  });
});

it('the fixture: its first transaction is a mint of a cat, so what comes back can carry one', () => {
  expect(btc.Transaction.fromPSBT(built.commitPsbt, PARSE).lockTime).toBe(21);
});
