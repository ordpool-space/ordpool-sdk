/**
 * @test-kind unit
 * Real:   the inscribe and batch flows, the watch-only signer, the wallet history, keys and signatures
 * Faked:  the person at the wallet outside the browser, the storage (in memory, with a size limit) and the node's answers
 * Proves: the finished reveal is stored before the commit is handed out, stays stored unless the pair goes out, and
 *         nothing is handed out when it cannot be stored or the payment address is a legacy one
 */
import { pageQueue } from './inscribe-history.js';
import { describe, expect, it, jest } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64 } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { NEVER, firstValueFrom, of, throwError, type Observable } from 'rxjs';

import { readWalletHistory, type WalletHistoryEntry } from '../history/wallet-history.js';
import { Network } from '../network.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { coinsOfPsbt } from '../history/check-history-entry.js';
import { inscribeAndBroadcast, inscribeBatchAndBroadcast } from './inscribe-orchestrator.js';
import type { InscribeBroadcastTransport } from './inscribe-package-broadcast.js';
import { EXPORT_COMMIT_WARNING } from './keep-before-export.js';
import { txidOf } from './wire-txid.js';

const KEY = new Uint8Array(32).fill(0xab);
const paymentPublicKey = secp256k1.getPublicKey(KEY, true);
const PAYMENT = btc.p2tr(schnorr.getPublicKey(KEY), undefined, btc.NETWORK, true).address!;
const LEGACY = btc.p2pkh(paymentPublicKey, btc.NETWORK).address!;
const ORDINALS = btc.p2tr(schnorr.getPublicKey(new Uint8Array(32).fill(0xce)), undefined, btc.NETWORK, true).address!;
const RECIPIENT = btc.p2tr(schnorr.getPublicKey(new Uint8Array(32).fill(0xcd)), undefined, btc.NETWORK, true).address!;
type Unsigned = { base64: string; hex: string };

/** A wallet outside the browser: signs the exported PSBT. */
const signs = ({ base64: b }: Unsigned): Observable<string> => {
  const tx = btc.Transaction.fromPSBT(base64.decode(b));
  tx.signIdx(KEY, 0, [btc.SigHash.DEFAULT, btc.SigHash.ALL]);
  return of(base64.encode(tx.toPSBT(0)));
};

const FLOWS = {
  single: (o: Options) => firstValueFrom(inscribeAndBroadcast({ ...shared(o), recipientAddress: RECIPIENT, body: new Uint8Array([1]), contentType: 'text/plain' })),
  batch: (o: Options) => firstValueFrom(inscribeBatchAndBroadcast({
    ...shared(o), mode: 'separate-outputs', recipientAddress: RECIPIENT, inscriptions: [1, 2].map((n) => ({ body: new Uint8Array([n]), contentType: 'text/plain', destination: RECIPIENT })),
  })),
};
interface Options { transport: InscribeBroadcastTransport; prompt: (unsigned: Unsigned) => Observable<string>; paymentAddress?: string; txid?: string }
const shared = ({ transport, prompt, paymentAddress = PAYMENT, txid = 'd'.repeat(64) }: Options) => ({
  ordinalsAddress: ORDINALS,
  actionInputs: { leavings: [] }, walletType: KnownOrdinalWalletType.xpub, paymentPublicKey, paymentAddress, feeRatePerVbyte: 5, network: Network.Mainnet,
  paymentOutput: { txid, vout: 0, value: 100_000, status: { confirmed: true } }, transport, promptForSignedPsbt: prompt,
});

/** A transport whose history refuses more than `limit` characters. */
function limited(limit: number, kept: WalletHistoryEntry[] = []) {
  let entries = kept;
  const storage = {
    load: () => entries,
    save: (list: readonly unknown[]) => {
      if (JSON.stringify(list).length > limit) throw new Error('quota');
      entries = readWalletHistory(list);
    },
    exclusive: pageQueue(),
  };
  return { ...recordingInscribeTransport(), history: { storage, earlier: null } };
}

describe.each(['single', 'batch'] as const)('%s inscribe with a wallet outside the browser', (flow) => {
  it('the finished reveal is stored when the commit is handed out, and one entry is left once the pair is out', async () => {
    const transport = recordingInscribeTransport();
    let shown: WalletHistoryEntry[] = [];
    let spends: string[] = [];
    const result = await FLOWS[flow]({
      transport,
      prompt: (unsigned) => { shown = [...transport.history.entries]; spends = coinsOfPsbt(base64.decode(unsigned.base64)); return signs(unsigned); },
    });
    const ids = Array.from({ length: flow === 'batch' ? 2 : 1 }, (_, i) => `${result.revealTxId}i${i}`);
    expect(shown).toEqual([{
      v: 2, kind: 'inscribe', createdAt: expect.any(Number), recipients: [RECIPIENT], payer: PAYMENT, ordinalsAddress: ORDINALS, status: 'exported', inscriptionIds: ids,
      commit: { txid: result.commitTxId, hex: null }, reveal: { txid: result.revealTxId, hex: transport.submitted[1] }, commitInputs: spends,
      oneTimeKey: expect.stringMatching(/^[0-9a-f]{64}$/),
    }]);
    expect(transport.history.entries).toMatchObject([{ status: 'pending', commit: { txid: result.commitTxId, hex: transport.submitted[0] } }]);
  });

  it('closing the dialog leaves the reveal stored, and a second export of the same coin stands beside it', async () => {
    const transport = recordingInscribeTransport();
    for (let i = 0; i < 2; i++) await expect(FLOWS[flow]({ transport, prompt: () => throwError(() => new Error('closed')) })).rejects.toThrow('closed');
    expect(transport.calls).toEqual([]);
    expect(transport.history.entries.map((e) => e.status)).toEqual(['exported', 'exported']);
  });

  it.each([
    ['nothing else on the list', [], ''],
    ['an older export on the list', ['export'], 'Discard an older export below. '],
  ])('no room, %s: nothing is handed out, and the person is told what helps', async (_, older, advice) => {
    const first = recordingInscribeTransport();
    if (older.length > 0) await FLOWS[flow]({ transport: first, prompt: () => throwError(() => new Error('closed')) }).catch(() => undefined);
    const kept = first.history.entries;
    const prompt = jest.fn(() => NEVER);
    const err = await FLOWS[flow]({ transport: limited(JSON.stringify(kept).length, kept), prompt }).catch((e) => e);
    expect(prompt).not.toHaveBeenCalled();
    expect({ code: err.code, userMessage: err.userMessage }).toEqual({
      code: 'export-not-saved',
      userMessage: `Your browser has no room left to keep the second transaction, so there is nothing to sign yet. ${advice}If you inscribed a lot in the last hour, wait until that has six confirmations, then try again. Do not clear the data of this site: it may hold transactions you still need.`,
    });
  });

  it.each([
    ['the check refuses the pair', { testPackage: async () => [{ txid: '', allowed: false, 'reject-reason': 'dust' }] }],
    ['the node takes neither', {
      submitPackage: async (hexes: readonly string[]) => [{
        endpoint: 'node', kind: 'result' as const,
        result: { package_msg: 'transaction failed', 'tx-results': Object.fromEntries(hexes.map((h, i) => [String(i), { txid: txidOf(h), error: 'dust' }])) },
      }],
    }],
  ])('%s: the entry stays an export, since the wallet that signed may still send the commit', async (_, over) => {
    const transport = { ...recordingInscribeTransport(), ...over } as ReturnType<typeof recordingInscribeTransport>;
    await expect(FLOWS[flow]({ transport, prompt: signs })).rejects.toMatchObject({ userMessage: expect.stringContaining('If you sent the first transaction from your wallet, ') });
    expect(transport.history.entries).toMatchObject([{ status: 'exported', commit: { hex: null } }]);
  });

  it('no room for the signed pair: the export with its reveal is still on the list, whole', async () => {
    const recorded = recordingInscribeTransport();
    const { storage } = recorded.history;
    let handedOut: WalletHistoryEntry[] = [];
    const full = { ...storage, save: (list: readonly unknown[]) => { if (handedOut.length > 0) throw new Error('quota'); return storage.save(list); } };
    const err = await FLOWS[flow]({
      transport: { ...recorded, history: { storage: full, earlier: null } } as ReturnType<typeof recordingInscribeTransport>,
      prompt: (unsigned) => { handedOut = [...recorded.history.entries]; return signs(unsigned); },
    }).catch((e) => e);
    expect([err.code, recorded.submitted]).toEqual(['pair-not-saved', []]);
    expect(handedOut).toHaveLength(1);
    expect(recorded.history.entries).toEqual(handedOut);
    expect(handedOut[0]).toMatchObject({ status: 'exported', reveal: { txid: err.signedPair.reveal.txid, hex: err.signedPair.reveal.hex } });
  });

  it('a legacy payment address never reaches the export', async () => {
    const transport = recordingInscribeTransport();
    const prompt = jest.fn(() => NEVER);
    await expect(FLOWS[flow]({ transport, prompt, paymentAddress: LEGACY })).rejects.toMatchObject({ code: 'unsupported-payment-address' });
    expect([prompt.mock.calls, transport.history.entries]).toEqual([[], []]);
  });
});

it('the warning beside the export', () => {
  expect(EXPORT_COMMIT_WARNING).toBe('Only sign it in your wallet, do not broadcast it there. This page sends it together with the second transaction, and without that one your inscription is lost.');
});
