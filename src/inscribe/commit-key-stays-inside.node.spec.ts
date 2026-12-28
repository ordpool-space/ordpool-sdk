/**
 * @test-kind unit
 * Real:   the inscribe orchestrators, the watch-only signer, keys and signatures, the wallet history, the open sends
 * Faked:  the coins, the scan, the node's answers, the person at the wallet
 * Proves: the private key of the commit output is in no result, error, page state, open send, list of the history,
 *         question to the wallet or console line; the storage holds it in its own field, and only the pure builders hand
 *         it to their caller
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { base64, hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { firstValueFrom, type Observable, of } from 'rxjs';
import { inspect } from 'util';

import { forgetOwnSpendsForTests } from '../cat21-core/own-spends.js';
import { oneCatUtxoPort } from '../cat21-core/cat-utxo-content.fixtures.js';
import type { WalletHistoryEntry } from '../history/wallet-history.js';
import { loadWalletHistory, type WalletHistoryStores } from '../history/wallet-history-store.js';
import { Network } from '../network.js';
import { recordingInscribeTransport } from '../testing/inscribe-transport.js';
import { openSendsWithoutNode } from '../testing/open-sends.js';
import { KnownOrdinalWalletType } from '../wallet/wallet.service.types.js';
import { inscribeChildAndBroadcast } from './inscribe-child-orchestrator.js';
import { InscribeMintOrchestrator } from './inscribe-mint-orchestrator.js';
import { inscribeAndBroadcast, inscribeBatchAndBroadcast } from './inscribe-orchestrator.js';
import type { InscribeBroadcastTransport } from './inscribe-package-broadcast.js';
import { createInscribeTransactions } from './inscription.service.helper.js';

const PAYMENT_KEY = new Uint8Array(32).fill(0xab);
const ORDINALS_KEY = new Uint8Array(32).fill(0xcd);
const paymentPublicKey = secp256k1.getPublicKey(PAYMENT_KEY, true);
const paymentAddress = btc.p2wpkh(paymentPublicKey, btc.NETWORK).address!;
const ordinals = btc.p2tr(schnorr.getPublicKey(ORDINALS_KEY), undefined, btc.NETWORK);
const recipientAddress = ordinals.address!;
const coin = { txid: 'c'.repeat(64), vout: 0, status: { confirmed: true }, value: 100_000 };
const ownedCoin = (digit: string, value: number) =>
  ({ txid: digit.repeat(64), vout: 0, value, scriptPubKey: ordinals.script, tapInternalKey: schnorr.getPublicKey(ORDINALS_KEY) });
const content = { body: new TextEncoder().encode('hello'), contentType: 'text/plain' };

const common = {
  ordinalsAddress: recipientAddress,
  actionInputs: { leavings: [] }, walletType: KnownOrdinalWalletType.xpub, paymentOutput: coin, paymentPublicKey, paymentAddress,
  recipientAddress, feeRatePerVbyte: 5, network: Network.Mainnet,
};

type Unsigned = { base64: string; hex: string };
/** The wallet: the payment key signs the commit, the ordinals key its own inputs of a reveal. */
function signed(unsigned: Unsigned): string {
  const tx = btc.Transaction.fromPSBT(base64.decode(unsigned.base64), { allowUnknownInputs: true });
  if (tx.inputsLength === 1) {
    tx.signIdx(PAYMENT_KEY, 0, [btc.SigHash.DEFAULT, btc.SigHash.ALL]);
    tx.finalize();
  } else {
    for (let i = 0; i < tx.inputsLength - 1; i++) tx.signIdx(ORDINALS_KEY, i);
  }
  return base64.encode(tx.toPSBT());
}

/** Every private key the code under test drew. */
let drawn: Uint8Array[];
let printed: unknown[];

beforeEach(() => {
  forgetOwnSpendsForTests();
  drawn = [];
  printed = [];
  const random = secp256k1.utils.randomPrivateKey.bind(secp256k1.utils);
  jest.spyOn(secp256k1.utils, 'randomPrivateKey').mockImplementation(() => {
    const key = random();
    drawn.push(Uint8Array.from(key));
    return key;
  });
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    jest.spyOn(console, level).mockImplementation((...args: unknown[]) => { printed.push(args); });
  }
});
afterEach(() => { jest.restoreAllMocks(); });

/** Every value reachable from `root`: own properties also when hidden, `cause`, getters, entries of maps and sets. */
function reachable(root: unknown): unknown[] {
  const seen = new Set<unknown>();
  const open = [root];
  while (open.length > 0) {
    const value = open.pop();
    if (seen.has(value)) continue;
    seen.add(value);
    if (value === null || typeof value !== 'object' || ArrayBuffer.isView(value)) continue;
    if (value instanceof Map) open.push(...value.keys(), ...value.values());
    if (value instanceof Set) open.push(...value);
    for (const name of Reflect.ownKeys(value)) open.push((value as Record<PropertyKey, unknown>)[name]);
  }
  return [...seen];
}

/** Whether one of the drawn keys is anywhere in `root`: as bytes, as hex, base64 or a list of numbers in a text, or in what a log would print. */
function holdsAKey(root: unknown): boolean {
  const keys = drawn.map((k) => hex.encode(k));
  const values = reachable(root);
  const bytes = values.filter((v): v is Uint8Array => v instanceof Uint8Array).map((v) => hex.encode(v));
  const texts = [
    ...values.filter((v): v is string => typeof v === 'string'),
    inspect(root, { depth: Infinity, showHidden: true, maxArrayLength: Infinity, maxStringLength: Infinity, breakLength: Infinity }),
  ].map((t) => t.replace(/\s|"\d+":/g, '')); // JSON writes bytes as {"0":1,"1":2}
  return drawn.some((key, i) => bytes.some((b) => b.includes(keys[i]))
    || texts.some((t) => t.toLowerCase().includes(keys[i]) || t.includes(base64.encode(key).replace(/=+$/, '')) || t.includes(Array.from(key).join(','))));
}

/** The node takes the commit and never the reveal. */
const revealNeverTaken = (): Partial<InscribeBroadcastTransport> => ({
  submitPackage: async () => [{ endpoint: 'x', kind: 'failed', status: -1, body: 'ECONNRESET' }],
  sendTransaction: async () => { throw new Error('min relay fee not met, 0 < 12'); },
});

/** What a page reads of the history, and what is stored beside the one field for the key. */
async function historyWithout(history: WalletHistoryStores & { readonly entries: WalletHistoryEntry[] }): Promise<unknown> {
  return [await loadWalletHistory(history), history.entries.map((e) => ({ ...e, oneTimeKey: null }))];
}
const storedKeys = (entries: readonly WalletHistoryEntry[]) => entries.map((e) => (e.kind === 'inscribe' ? e.oneTimeKey : undefined));

describe('the search itself', () => {
  it('finds the key in what a pure builder returns, which is the one place that hands it out', () => {
    const built = createInscribeTransactions({ ...common, ...content });
    expect(drawn).toHaveLength(1);
    expect(built.ephemeral.privKey).toEqual(drawn[0]);
    expect(holdsAKey(built)).toBe(true);
    expect(holdsAKey({ ...built, ephemeral: null })).toBe(false);
  });

  it.each<[string, (key: Uint8Array) => unknown]>([
    ['bytes', (k) => ({ a: [k] })],
    ['bytes inside longer bytes', (k) => Uint8Array.from([1, ...k, 2])],
    ['hex in a sentence', (k) => `key ${hex.encode(k)}!`],
    ['base64', (k) => base64.encode(k)],
    ['JSON', (k) => JSON.stringify({ k })],
    ['a list of numbers', (k) => Array.from(k)],
    ['the cause of an error', (k) => new Error('x', { cause: { k } })],
    ['a hidden property', (k) => Object.defineProperty({}, 'k', { value: k, enumerable: false })],
    ['a map', (k) => new Map([['k', k]])],
  ])('finds the key as %s', (_, hide) => {
    drawn = [Uint8Array.from({ length: 32 }, (_v, i) => i + 100)];
    expect(holdsAKey(hide(drawn[0]))).toBe(true);
  });
});

const parent = ownedCoin('a', 546);
const flows: [string, (transport: InscribeBroadcastTransport, ask: (u: Unsigned) => Observable<string>, told: (handed: unknown) => void) => Promise<unknown>][] = [
  ['one inscription', (transport, promptForSignedPsbt, told) => firstValueFrom(inscribeAndBroadcast({
    ...common, ...content, transport, promptForSignedPsbt, onCommitSigned: told, onCommitHandedOut: told, onRemaker: told }))],
  ['a child', (transport, promptForSignedPsbt, told) => firstValueFrom(inscribeChildAndBroadcast({
    ...common, ...content, transport, promptForSignedPsbt, onCommitSigned: told, onCommitHandedOut: told,
    parentInscriptionId: `${'b'.repeat(64)}i0`, parentUtxo: { utxo: parent, returnAddress: recipientAddress } }))],
  ['a batch', (transport, promptForSignedPsbt, told) => firstValueFrom(inscribeBatchAndBroadcast({
    ...common, transport, promptForSignedPsbt, onCommitSigned: told, onCommitHandedOut: told, onRemaker: told, mode: 'separate-outputs', inscriptions: [content, content] }))],
  ['a batch with a parent', (transport, promptForSignedPsbt, told) => firstValueFrom(inscribeBatchAndBroadcast({
    ...common, transport, promptForSignedPsbt, onCommitSigned: told, onCommitHandedOut: told, onRemaker: told, mode: 'shared-output', inscriptions: [content, content],
    parents: [{ id: `${'b'.repeat(64)}i0`, utxo: parent, returnAddress: recipientAddress }] }))],
  ['a batch on chosen sats', (transport, promptForSignedPsbt, told) => firstValueFrom(inscribeBatchAndBroadcast({
    ...common, transport, promptForSignedPsbt, onCommitSigned: told, onCommitHandedOut: told, onRemaker: told, mode: 'satpoints',
    inscriptions: [{ ...content, satpoint: ownedCoin('5', 4_000) }, { ...content, satpoint: ownedCoin('6', 6_000) }] }))],
];

describe.each(flows)('%s', (_, act) => {
  it.each<[string, () => Partial<InscribeBroadcastTransport>, unknown]>([
    ['sent', () => ({}), null],
    ['the commit may be out and the reveal is not', revealNeverTaken, 'reveal-pending'],
    ['refused by the node', () => recordingInscribeTransport({ refuseLast: 'dust' }), 'package-rejected'],
    ['the node cannot be asked', () => ({ testPackage: async () => { throw new Error('down'); } }), 'package-check-unavailable'],
  ])('%s: the key is nowhere outside', async (_name, over, code) => {
    const recording = recordingInscribeTransport();
    const transport = { ...recording, ...over(), history: recording.history };
    const asked: unknown[] = [];
    const outcome = await act(transport, (u) => { asked.push(u, base64.decode(u.base64)); return of(signed(u)); }, (v) => { asked.push(v); })
      .then((result) => ({ result, code: null }), (error: { code: string }) => ({ error, code: error.code }));
    expect(outcome.code).toBe(code);
    expect(drawn).toHaveLength(1);
    expect(asked.length).toBeGreaterThan(0);
    expect(['outcome', outcome, 'asked', asked, 'history', await historyWithout(recording.history), 'console', printed].filter(holdsAKey)).toEqual([]);
    expect(storedKeys(recording.history.entries)).toEqual([hex.encode(drawn[0])]);
  });
});

describe('the page', () => {
  it.each<[string, () => Partial<InscribeBroadcastTransport>, string]>([
    ['sent', () => ({}), 'success'],
    ['the commit may be out and the reveal is not', revealNeverTaken, 'error'],
  ])('%s: the key is in no state the page saw, and not in the open sends', async (_, over, state) => {
    const recording = recordingInscribeTransport();
    const openSends = openSendsWithoutNode();
    const o = new InscribeMintOrchestrator({
      openSends, getUtxos: async () => [coin], scan: { classify: async () => 'clean' as const }, network: Network.Mainnet,
      catUtxoContent: oneCatUtxoPort, transport: { ...recording, ...over(), history: recording.history },
    });
    const states: unknown[] = [];
    const isReady = new Promise<void>((resolve) => { o.subscribe((s) => { states.push(s); if (s.previewUpToDate && s.fundingRecommendation.status === 'auto') resolve(); }); });
    await o.setWallet({
      type: KnownOrdinalWalletType.xpub, paymentAddress, paymentPublicKey: hex.encode(paymentPublicKey),
      ordinalsAddress: recipientAddress, ordinalsPublicKey: hex.encode(schnorr.getPublicKey(ORDINALS_KEY)),
    });
    o.setContent({ source: { kind: 'file', ...content } });
    o.setFeeRate(5);
    await isReady;
    const answer = await o.mint(async (u) => signed(u)).then((r) => r, (e: unknown) => e);
    expect(o.getSnapshot().state).toBe(state);
    expect(drawn.length).toBeGreaterThan(0);
    expect(['answer', answer, 'states', states, 'open', openSends, 'history', await historyWithout(recording.history), 'console', printed].filter(holdsAKey)).toEqual([]);
    expect(storedKeys(recording.history.entries)).toEqual([hex.encode(drawn[drawn.length - 1])]);
  });
});
