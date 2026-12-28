/**
 * @test-kind unit
 * Real:   the history format, txids computed from transactions built here
 * Faked:  nothing
 * Proves: what counts as an entry, that nothing else is dropped, what a confirmed entry keeps, which entries fall
 *         out at the limits, and whose an entry is
 */
import { describe, expect, it } from '@jest/globals';

import { historyTx } from './history-tx.fixtures.js';
import {
  addToWalletHistory, settledHistoryEntry, entryBelongsTo, historyEntryTxid, MAX_CONFIRMED_ENTRIES, MAX_NOT_SENT_ENTRIES,
  readWalletHistory, readWalletHistoryEntry, unreadableWalletHistoryEntries, type CatMintHistoryEntry, type InscribeHistoryEntry, type WalletHistoryEntry,
} from './wallet-history.js';

const [COMMIT, REVEAL, MINT] = [historyTx(1), historyTx(2), historyTx(3)];
const COIN = `${'cd'.repeat(32)}:0`;
const base = { v: 2 as const, createdAt: 5, recipients: ['bc1pmine'], payer: 'bc1qmine' };
const inscribe: InscribeHistoryEntry = { ...base, kind: 'inscribe', commit: COMMIT, reveal: REVEAL, inscriptionIds: [`${REVEAL.txid}i0`], commitInputs: [COIN], status: 'pending' };
const mint: CatMintHistoryEntry = { ...base, kind: 'cat-mint', tx: MINT, status: 'pending' };
const keyed: InscribeHistoryEntry = { ...inscribe, oneTimeKey: '1f'.repeat(32) };
const exported: InscribeHistoryEntry = { ...inscribe, status: 'exported', commit: { txid: COMMIT.txid, hex: null } };

describe('reading an entry', () => {
  it.each([
    ['an inscribe', inscribe],
    ['an inscribe whose coins are not known', { ...inscribe, commitInputs: null }],
    ['an exported commit', exported],
    ['an inscribe with its one-time key', keyed],
    ['an inscribe with the ordinals address of the wallet that paid', { ...keyed, ordinalsAddress: 'bc1pown' }],
    ['a confirmed inscribe', settledHistoryEntry(inscribe)],
    ['a cat mint', mint],
    ['a cat mint the node lost', { ...mint, status: 'missing' }],
    ['a confirmed cat mint', settledHistoryEntry(mint)],
    ['one without a known address', { ...mint, recipients: [], payer: null }],
  ])('%s comes back from JSON as it was', (_, entry) => {
    expect(readWalletHistoryEntry(JSON.parse(JSON.stringify(entry)))).toEqual(entry);
  });

  it.each([
    ['an entry of format 1', { ...inscribe, v: 1 }],
    ['an unknown kind', { ...mint, kind: 'transfer' }],
    ['a status of the other kind', { ...mint, status: 'commit-only' }],
    ['a hex that is another transaction', { ...mint, tx: { txid: MINT.txid, hex: REVEAL.hex } }],
    ['a hex that is no transaction', { ...mint, tx: { txid: MINT.txid, hex: 'zz' } }],
    ['a waiting mint without its transaction', { ...mint, tx: { txid: MINT.txid, hex: null } }],
    ['a waiting inscribe without its commit', { ...inscribe, commit: { txid: COMMIT.txid, hex: null } }],
    ['an exported commit without its reveal', { ...exported, reveal: { txid: REVEAL.txid, hex: null } }],
    ['an exported commit without its coins', { ...exported, commitInputs: null }],
    ['an empty list of coins', { ...inscribe, commitInputs: [] }],
    ['no recipients field', { ...mint, recipients: undefined }],
    ['no payer field', { ...mint, payer: undefined }],
    ['no time', { ...mint, createdAt: 'yesterday' }],
    ['an inscription id that is none', { ...inscribe, inscriptionIds: ['x'] }],
    ['text', 'broken'],
  ])('%s is no entry, and is handed on as it is', (_, stored) => {
    expect([readWalletHistory([mint, stored]), unreadableWalletHistoryEntries([mint, stored])]).toEqual([[mint], [stored]]);
  });

  it.each([['empty', ''], ['a number', 7]])('an ordinals address that is none (%s) is left out', (_, ordinalsAddress) => {
    expect(readWalletHistory([{ ...keyed, ordinalsAddress }])).toEqual([keyed]);
  });

  it.each([['too short', '1f'], ['no hex', 'zz'.repeat(32)], ['a number', 7]])('a one-time key that is none (%s) is left out, and the signed transactions stay', (_, oneTimeKey) => {
    expect(readWalletHistory([{ ...inscribe, oneTimeKey }])).toEqual([inscribe]);
  });

  it('nothing stored is an empty history, and a value that is no list is one unreadable entry', () => {
    expect([readWalletHistory(null), unreadableWalletHistoryEntries(undefined), unreadableWalletHistoryEntries('{"cut')]).toEqual([[], [], ['{"cut']]);
  });
});

describe('keeping entries', () => {
  it('a confirmed entry keeps the ids and drops the transactions', () => {
    expect([settledHistoryEntry(inscribe), settledHistoryEntry(mint)]).toEqual([
      { ...inscribe, status: 'confirmed', commit: { txid: COMMIT.txid, hex: null }, reveal: { txid: REVEAL.txid, hex: null } },
      { ...mint, status: 'confirmed', tx: { txid: MINT.txid, hex: null } },
    ]);
  });

  it('a confirmed entry drops the one-time key', () => {
    expect(settledHistoryEntry(keyed)).toEqual(settledHistoryEntry(inscribe));
  });

  it('newest first, and an entry for the same transaction is replaced', () => {
    const newer = { ...mint, createdAt: 9 };
    const again = { ...inscribe, status: 'commit-only' as const };
    expect(addToWalletHistory(addToWalletHistory([inscribe], newer), again)).toEqual([newer, again]);
  });

  it('only settled entries fall out, the oldest first', () => {
    const many = (count: number, status: 'confirmed' | 'not-sent' | 'missing') =>
      Array.from({ length: count }, (_, i): CatMintHistoryEntry => ({ ...mint, createdAt: i, status, tx: { txid: `${status.length}${i}`.padStart(64, '0'), hex: null } }));
    const shallow = Array.from({ length: MAX_CONFIRMED_ENTRIES + 3 }, (_, i): CatMintHistoryEntry => ({ ...mint, createdAt: 10_000 + i, status: 'confirmed', tx: { txid: `9${i}`.padStart(64, '0'), hex: '00' } }));
    const history = [...shallow, ...many(MAX_CONFIRMED_ENTRIES + 3, 'confirmed'), ...many(MAX_NOT_SENT_ENTRIES + 3, 'not-sent'), ...many(600, 'missing')];
    const kept = addToWalletHistory(history, inscribe);
    const isShallow = (e: WalletHistoryEntry) => e.kind === 'cat-mint' && e.tx.hex === '00';
    expect(kept.filter(isShallow)).toHaveLength(shallow.length);
    const of = (status: string) => kept.filter((e) => e.status === status && !isShallow(e)).map((e) => e.createdAt);
    expect([of('confirmed').length, Math.min(...of('confirmed')), of('not-sent').length, Math.min(...of('not-sent')), of('missing').length, kept.some((e) => historyEntryTxid(e) === COMMIT.txid)])
      .toEqual([MAX_CONFIRMED_ENTRIES, 3, MAX_NOT_SENT_ENTRIES, 3, 600, true]);
  });
});

it('an entry is the wallet\'s when it paid or receives, and when nobody is named as the payer', () => {
  const wallet = { paymentAddress: 'bc1qmine', ordinalsAddress: 'bc1pmine' };
  const of = (payer: string | null, ...recipients: string[]) => entryBelongsTo({ payer, recipients }, wallet);
  expect([of('bc1qmine', 'bc1pother'), of('bc1pmine'), of('bc1qother', 'bc1pother', 'bc1pmine'), of(null, 'bc1pother'), of('bc1qother', 'bc1pother')])
    .toEqual([true, true, true, true, false]);
});
