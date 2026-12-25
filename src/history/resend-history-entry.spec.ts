/**
 * @test-kind unit
 * Real:   resendFromWalletHistory, the store, the check and the failure sentences
 * Faked:  the storage (in memory) and a node that keeps what it accepts
 * Proves: the kept transactions go out unchanged, whether it worked is what the node knows afterwards, and a pair
 *         the dry run refuses is not sent
 */
import { expect, it } from '@jest/globals';
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';

import type { PackageAcceptResult } from '../inscribe/inscribe-package-broadcast.js';
import { isOwnSpend, rememberOwnSpend } from '../cat21-core/own-spends.js';
import { txidOf } from '../inscribe/wire-txid.js';
import { memoryWalletHistory } from '../testing/inscribe-transport.js';
import { coinsOf, type HistoryNodePorts } from './check-history-entry.js';
import { historyTx } from './history-tx.fixtures.js';
import { historySentence } from './history-sentences.js';
import { resendFromWalletHistory } from './resend-history-entry.js';
import type { CatMintHistoryEntry, InscribeHistoryEntry } from './wallet-history.js';

const [COMMIT, REVEAL, MINT] = [historyTx(1), historyTx(2), historyTx(3)];
const base = { v: 2 as const, createdAt: 5, recipients: [], payer: null };
const mint: CatMintHistoryEntry = { ...base, kind: 'cat-mint', tx: MINT, status: 'missing' };
const pair: InscribeHistoryEntry = { ...base, kind: 'inscribe', commit: COMMIT, reveal: REVEAL, inscriptionIds: [`${REVEAL.txid}i0`], commitInputs: null, status: 'commit-missing' };

/** A node that knows `known` and everything it is sent, unless it refuses with `refuse`. */
function fakeNode({ known = [] as string[], refuse = null as string | null, refusePackage = null as string | null } = {}) {
  const mempool = new Set(known);
  const sent: string[][] = [];
  const node: HistoryNodePorts = {
    txStatus: async (txid) => (mempool.has(txid) ? 'mempool' : 'missing'),
    spenderOf: async () => ({ by: null }),
    txHex: async () => { throw new Error('unknown'); },
    tipHeight: async () => 100,
    blockHeightOf: async () => 1,
    refusalOf: async (hex) => refuse ?? (mempool.has(txidOf(hex)) ? 'txn-already-in-mempool' : null),
    sendTransaction: async (hex) => {
      sent.push([hex]);
      if (refuse) throw new Error(refuse);
      mempool.add(txidOf(hex));
      return txidOf(hex);
    },
  };
  const packages = {
    testPackage: async (hexes: readonly string[]): Promise<PackageAcceptResult[]> => hexes.map((h) => {
      const reason = refusePackage ?? (mempool.has(txidOf(h)) ? 'txn-already-in-mempool' : null);
      return { txid: txidOf(h), allowed: reason === null, 'reject-reason': reason };
    }),
    submitPackage: async (hexes: readonly string[]) => {
      sent.push([...hexes]);
      hexes.forEach((h) => mempool.add(txidOf(h)));
      return [{ endpoint: 'node', kind: 'result' as const, result: { package_msg: 'success', 'tx-results': {} } }];
    },
  };
  return { node, packages, sent };
}
async function resend(entry: CatMintHistoryEntry | InscribeHistoryEntry, options: Parameters<typeof fakeNode>[0] = {}) {
  const stores = memoryWalletHistory();
  await stores.storage.save([entry]);
  const { node, packages, sent } = fakeNode(options);
  const r = await resendFromWalletHistory(stores, (entry.kind === 'inscribe' ? COMMIT : MINT).txid, node, packages);
  return { sent, stored: stores.entries[0].status, failure: r.failure?.failureCode ?? null, raw: r.failure?.errorMessage ?? null, ...(r.failure && { sentence: r.failure.userMessage }) };
}

it('a mint goes out as it was signed and waits again', async () => {
  expect(await resend(mint)).toEqual({ sent: [[MINT.hex]], stored: 'pending', failure: null, raw: null });
});

it('a refusal of a mint the node has is a success', async () => {
  expect(await resend(mint, { known: [MINT.txid], refuse: 'txn-already-in-mempool' })).toEqual({ sent: [[MINT.hex]], stored: 'pending', failure: null, raw: null });
});

it('a refusal of a mint the node has in a block the index does not show yet is a success', async () => {
  expect(await resend(mint, { refuse: 'Transaction outputs already in utxo set' })).toEqual({ sent: [[MINT.hex]], stored: 'missing', failure: null, raw: null });
});

it('a mint the node refuses stays missing, with the reason', async () => {
  expect(await resend(mint, { refuse: 'min relay fee not met' })).toEqual({ sent: [[MINT.hex]], stored: 'missing', failure: 'fee-below-relay-minimum', raw: 'min relay fee not met',
    sentence: 'The fee of this transaction is below what the network accepts right now. The fee cannot be changed, but you can send it again later, when fees are lower.' });
});

it('a mint that cannot replace another one for the same coin: the coin is used twice, and there is nothing to send again', async () => {
  const stores = memoryWalletHistory();
  await stores.storage.save([mint]);
  const { node, packages } = fakeNode({ refuse: 'insufficient fee' });
  const { checked, entries, failure } = await resendFromWalletHistory(stores, MINT.txid, node, packages);
  expect([failure?.userMessage, historySentence(entries[0], checked[MINT.txid]?.finding)]).toEqual([
    'Another transaction already spends the same coin, and this one does not pay enough to replace it, so it was not accepted. Its fee cannot be changed.',
    { sentence: 'Another transaction spends the same coin. We are waiting to see which one is confirmed.', action: null },
  ]);
});

it('an inscribe goes out as a pair', async () => {
  expect(await resend(pair)).toEqual({ sent: [[COMMIT.hex, REVEAL.hex]], stored: 'pending', failure: null, raw: null });
});

it('a pair the dry run refuses is not sent', async () => {
  expect(await resend(pair, { refusePackage: 'min relay fee not met' })).toEqual({
    sent: [], stored: 'commit-missing', failure: 'fee-below-relay-minimum', raw: 'min relay fee not met; min relay fee not met',
    sentence: 'The fee of this transaction is below what the network accepts right now. The fee cannot be changed, but you can send it again later, when fees are lower.',
  });
});

it('when the commit is out already only the reveal is sent', async () => {
  expect(await resend(pair, { known: [COMMIT.txid] })).toEqual({ sent: [[REVEAL.hex]], stored: 'pending', failure: null, raw: null });
});

it('an entry that is not on the list is refused', async () => {
  const { node, packages } = fakeNode();
  await expect(resendFromWalletHistory(memoryWalletHistory(), MINT.txid, node, packages)).rejects.toThrow(`the history has no entry for ${MINT.txid}`);
});

const kept = () => [MINT, COMMIT, REVEAL].map((tx) => isOwnSpend(coinsOf(tx)[0]));

it.each<[string, CatMintHistoryEntry | InscribeHistoryEntry, Parameters<typeof fakeNode>[0], boolean[]]>([
  ['a mint goes out', mint, {}, [true, false, false]],
  ['the node has the mint', mint, { known: [MINT.txid], refuse: 'txn-already-in-mempool' }, [true, false, false]],
  ['the node has the mint in a block', mint, { refuse: 'Transaction outputs already in utxo set' }, [true, false, false]],
  ['the mint is refused', mint, { refuse: 'min relay fee not met' }, [false, false, false]],
  ['nobody knows whether the mint went out', mint, { refuse: 'Failed to fetch' }, [false, false, false]],
  ['a pair goes out', pair, {}, [false, true, true]],
  ['the pair is refused', pair, { refusePackage: 'min relay fee not met' }, [false, false, false]],
  ['the node has the commit and refuses the reveal', pair, { known: [COMMIT.txid], refuse: 'min relay fee not met' }, [false, true, false]],
])('the page keeps the coins of what the node has: %s', async (_, entry, options, expected) => {
  await resend(entry, options);
  expect(kept()).toEqual(expected);
});

it('the page keeps the coins of a mint the node took, also when the index does not show it yet', async () => {
  const stores = memoryWalletHistory();
  await stores.storage.save([mint]);
  const { node, packages } = fakeNode();
  await resendFromWalletHistory(stores, MINT.txid, { ...node, txStatus: async () => 'missing' }, packages);
  expect(kept()).toEqual([true, false, false]);
});

it.each([['mint', mint, MINT], ['pair', pair, COMMIT]] as const)('a %s whose coin another transaction of this page spends is not sent', async (_, entry, tx) => {
  const [txid, index] = coinsOf(tx)[0].split(':');
  rememberOwnSpend(hex.encode(btc.RawTx.encode({ version: 2, segwitFlag: true, witnesses: [[new Uint8Array(64).fill(1)]], lockTime: 0, inputs: [{ txid: hex.decode(txid), index: Number(index), finalScriptSig: new Uint8Array(), sequence: 0xfffffffd }], outputs: [{ amount: 1_000n, script: new Uint8Array(22) }] })));
  expect(await resend(entry)).toMatchObject({ sent: [], failure: 'inputs-missing-or-spent' });
});
