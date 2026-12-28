/**
 * @test-kind unit
 * Real:   every function that changes a stored list, the pair broadcast, the cat mint, the inscribe export
 * Faked:  the storage (one lock per list that notes a second request from inside), the node's answers, the wallet
 * Proves: while a list is locked nothing but the storage is asked, no lock is requested from inside itself, and the
 *         page's own list is always locked before the earlier one
 */
import * as btc from '@scure/btc-signer';
import { firstValueFrom, of } from 'rxjs';

import { broadcastCommitAndReveal } from '../inscribe/inscribe-package-broadcast.js';
import { inscribeHistoryRecord, type InscribeHistoryStorage } from '../inscribe/inscribe-history.js';
import { keptBeforeExport } from '../inscribe/keep-before-export.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import type { HistoryNodePorts } from './check-history-entry.js';
import { historyTx } from './history-tx.fixtures.js';
import { resendFromWalletHistory } from './resend-history-entry.js';
import { sendCatMint } from './send-cat-mint.js';
import { entryOfRecord, recordWalletHistory, refreshWalletHistory, removeFromWalletHistory } from './wallet-history-store.js';

const [COMMIT, REVEAL, OLD_COMMIT, OLD_REVEAL, MINT] = [1, 2, 3, 4, 5].map((coin) => historyTx(coin));
const entry = entryOfRecord(inscribeHistoryRecord({ commit: COMMIT, reveal: REVEAL }, [`${REVEAL.txid}i0`], 2));
const record = inscribeHistoryRecord({ commit: OLD_COMMIT, reveal: OLD_REVEAL }, [`${OLD_REVEAL.txid}i0`], 1);

function watched() {
  const held: string[] = [];
  const locked: string[] = [];
  const wrong: string[] = [];
  const list = (name: string, value: unknown): InscribeHistoryStorage => ({
    load: () => value,
    save: (next) => { value = next; },
    // The specs run one action at a time, so a second request while the lock is held comes from inside it.
    exclusive: async (work) => {
      if (held.includes(name)) { wrong.push(`${name} inside ${held.join(' and ')}`); throw new Error('would wait forever'); }
      held.push(name);
      locked.push([...held].join(' > '));
      try { return await work(); } finally { held.splice(held.indexOf(name), 1); }
    },
  });
  /** An outside party: every call is noted when a lock is held. */
  const outside = <A extends unknown[], R>(name: string, answer: (...args: A) => R) => (...args: A): R => {
    if (held.length > 0) wrong.push(`${name} while ${held.join(' and ')} is locked`);
    return answer(...args);
  };
  const node: HistoryNodePorts = {
    txStatus: outside('txStatus', async (txid: string) => (txid === COMMIT.txid || txid === OLD_COMMIT.txid ? 'mempool' as const : 'missing' as const)),
    spenderOf: outside('spenderOf', async () => ({ by: null })),
    txHex: outside('txHex', async () => { throw new Error('unknown'); }),
    tipHeight: outside('tipHeight', async () => 100),
    blockHeightOf: outside('blockHeightOf', async () => 1),
    refusalOf: outside('refusalOf', async () => null),
    sendTransaction: outside('sendTransaction', async () => 'txid'),
  };
  const stores = { storage: list('own', [entry]), earlier: list('earlier', [record]) };
  const recording = recordingInscribeTransport();
  const transport = {
    history: stores, txStatus: node.txStatus, sendTransaction: node.sendTransaction,
    testPackage: outside('testPackage', (hexes: readonly string[]) => recording.testPackage([...hexes])),
    submitPackage: outside('submitPackage', (hexes: readonly string[]) => recording.submitPackage([...hexes])),
  };
  return { stores, node, transport, outside, locked, wrong };
}

const PAIR = {
  commitHex: COMMIT.hex, revealHex: REVEAL.hex, commitTxId: COMMIT.txid, revealTxId: REVEAL.txid, commitAddress: 'bcrt1pcommit',
  inscriptionCount: 1, recipients: ['bcrt1pto'], payer: 'bcrt1qpayer', ordinalsAddress: 'bcrt1pown',
  walletType: KnownOrdinalWalletType.xpub, oneTimeKey: '1f'.repeat(32),
};

it.each<[string, (w: ReturnType<typeof watched>) => Promise<unknown>, string[]]>([
  ['refresh both lists', (w) => refreshWalletHistory(w.stores, w.node), ['own', 'own > earlier']],
  ['resend', (w) => resendFromWalletHistory(w.stores, COMMIT.txid, w.node, w.transport), ['own', 'own > earlier']],
  ['remove', (w) => removeFromWalletHistory(w.stores, COMMIT.txid), ['own', 'own > earlier']],
  ['record', (w) => recordWalletHistory(w.stores.storage, entry), ['own']],
  ['remove a record of the earlier list', (w) => removeFromWalletHistory(w.stores, OLD_COMMIT.txid), ['own', 'own > earlier']],
  ['send a record of the earlier list again', (w) => resendFromWalletHistory(w.stores, OLD_COMMIT.txid, w.node, w.transport), ['own', 'own > earlier']],
  ['send a pair', (w) => broadcastCommitAndReveal(w.transport, PAIR), ['own']],
  ['send a cat mint', (w) => sendCatMint({ hex: MINT.hex, recipient: 'a', payer: 'b', sentBefore: false }, w.stores.storage, w.outside('send', async () => MINT.txid), () => undefined), ['own']],
  ['export a commit', (w) => firstValueFrom(keptBeforeExport(
    { promptForSignedPsbt: w.outside('wallet', () => of('signed')) }, w.stores.storage,
    { commitPsbt: btc.Transaction.fromRaw(Buffer.from(COMMIT.hex, 'hex'), { allowUnknownInputs: true, allowUnknownOutputs: true }).toPSBT(), commitTxid: COMMIT.txid, revealHex: REVEAL.hex, revealTxid: REVEAL.txid }, PAIR,
  )!({ base64: '', hex: '' })), ['own']],
])('%s', async (_, act, locks) => {
  const w = watched();
  await act(w);
  expect(w.wrong).toEqual([]);
  expect([...new Set(w.locked)]).toEqual(locks);
});
