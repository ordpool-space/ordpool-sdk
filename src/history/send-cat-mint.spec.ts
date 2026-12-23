/**
 * @test-kind unit
 * Real:   sendCatMint, the store and the format
 * Faked:  the storage (in memory) and the sending
 * Proves: the mint is kept before it is sent, only a clear refusal marks it as not sent, and a full storage does not stop it
 */
import { pageQueue } from '../inscribe/inscribe-history.js';
import { expect, it } from '@jest/globals';

import { memoryWalletHistory } from '../testing/inscribe-transport.js';
import { historyTx } from './history-tx.fixtures.js';
import { sendCatMint } from './send-cat-mint.js';

const MINT = historyTx(1);
const mint = { hex: MINT.hex, recipient: 'bc1pcat', payer: 'bc1qpay', sentBefore: false };
const kept = { v: 2, kind: 'cat-mint', createdAt: expect.any(Number), recipients: ['bc1pcat'], payer: 'bc1qpay', tx: MINT, status: 'pending' };

it('is on the list before it is sent, and stays there', async () => {
  const h = memoryWalletHistory();
  const atSend: unknown[] = [];
  const result = await sendCatMint(mint, h.storage, async () => { atSend.push(...h.entries); return MINT.txid; });
  expect([result, atSend, h.entries]).toEqual([{ txId: MINT.txid, historyError: null }, [kept], [kept]]);
});

it.each([
  ['min relay fee not met, 100 < 141', 'not-sent'],
  ['dust', 'not-sent'],
  ['bad-txns-inputs-missingorspent', 'pending'],
  ['txn-already-known', 'pending'],
  ['The network is busy and did not take the transaction. Nothing was sent. Try again shortly.', 'not-sent'],
  ['Failed to fetch', 'pending'],
  ['something nobody has seen', 'pending'],
])('fails with "%s": %s, and the failure is handed on', async (reason, status) => {
  const h = memoryWalletHistory();
  await expect(sendCatMint(mint, h.storage, async () => { throw new Error(reason); })).rejects.toThrow(reason);
  expect(h.entries).toEqual([{ ...kept, status }]);
});

it('a clear refusal leaves the mint open when a wallet may have sent it itself', async () => {
  const h = memoryWalletHistory();
  await expect(sendCatMint({ ...mint, sentBefore: true }, h.storage, async () => { throw new Error('min relay fee not met'); })).rejects.toThrow('min relay');
  expect(h.entries).toEqual([kept]);
});

it('a storage without room does not stop the mint, and says why it is on no list', async () => {
  const sent: string[] = [];
  const result = await sendCatMint(mint, { load: () => null, save: () => { throw new Error('quota'); }, exclusive: pageQueue() }, async (h) => { sent.push(h); return MINT.txid; });
  expect([result, sent]).toEqual([{ txId: MINT.txid, historyError: 'quota' }, [MINT.hex]]);
});
